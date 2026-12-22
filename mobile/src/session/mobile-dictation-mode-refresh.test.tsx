import { createElement, useEffect, useState } from 'react'
import { act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMobileSessionDictationSetup } from '../dictation/use-mobile-session-dictation-setup'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { MobileTerminalInputActions } from './MobileTerminalInputActions'

const env = vi.hoisted(() => ({
  focused: true,
  connected: false,
  mode: 'hold',
  reads: 0,
  enabled: true,
  foreground: new Set<(state: string) => void>(),
  slowReply: Promise.resolve<RpcResponse | null>(null),
  deferReply: false,
  refuseRead: false
}))

vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    useEffect(() => (env.focused ? effect() : undefined), [effect, env.focused])
  }
}))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    AppState: {
      addEventListener: (_event: string, listener: (state: string) => void) => {
        env.foreground.add(listener)
        return { remove: () => env.foreground.delete(listener) }
      }
    }
  })
)
vi.mock('../platform/speech/on-device-speech', () => ({ useOnDeviceSpeech: () => null }))
vi.mock('../dictation/MobileDictationLiveControls', () => ({
  MobileDictationMicIcon: () => null,
  MobileDictationRetryButton: () => null
}))

// Mocked react-native components are string tags that ReactTestInstance's ElementType omits.
function hostType(node: ReactTestInstance): unknown {
  return node.type
}

function setupReply(mode: string, enabled = true): RpcResponse {
  return rpcOk({ enabled, selectedModelId: 'model', dictationMode: mode, models: [] })
}

const client = rpcTestClient(async () => {
  env.reads += 1
  if (env.refuseRead || !env.connected) {
    throw new Error('speech.models.list unavailable')
  }
  return (env.deferReply ? await env.slowReply : null) ?? setupReply(env.mode, env.enabled)
})
client.getState.mockImplementation(() => (env.connected ? 'connected' : 'reconnecting'))

let renderer: ReactTestRenderer | null = null

function Probe() {
  const [dictationMode, setDictationMode] = useState<string | undefined>('toggle')
  const [dictationEnabled, setDictationEnabled] = useState(true)
  const [, setShowDictationSetup] = useState(false)
  useMobileSessionDictationSetup({
    client,
    connState: client.getState(),
    worktreeId: 'worktree',
    setShowDictationSetup,
    setDictationMode,
    setDictationEnabled
  })
  return createElement(MobileTerminalInputActions, {
    canSend: env.connected,
    isAttaching: false,
    dictation: { isStarting: false, isRecording: false, isProcessing: false },
    dictationMode,
    dictationEnabled,
    buttonStyle: {},
    activeButtonStyle: {},
    disabledButtonStyle: {},
    onAttachImage: () => {},
    onAttachFile: () => {},
    onDictationToggle: () => {},
    onDictationPressIn: () => {},
    onDictationPressOut: () => {},
    onDictationCancel: () => {}
  })
}

async function render(): Promise<void> {
  const current = renderer
  if (current) {
    await act(async () => current.update(createElement(Probe)))
  } else {
    renderer = await mountTreeAsync(createElement(Probe))
  }
}

async function foreground(): Promise<void> {
  await act(async () => {
    for (const listener of env.foreground) {
      listener('active')
    }
  })
}

/** Parks the next read; the returned function delivers its answer. */
function holdRead() {
  const reply = deferredPromise<RpcResponse | null>()
  env.deferReply = true
  env.slowReply = reply.promise
  return (response: RpcResponse) => act(async () => reply.resolve(response))
}

/** What a press on the mic does: hold binds press-in/out, toggle binds a tap. */
function micBinding(): 'hold' | 'toggle' | 'inert' | 'hidden' {
  const mic = renderer?.root.findAll(
    (node) => hostType(node) === 'Pressable' && node.props.accessibilityLabel === 'Dictate'
  )[0]
  if (!mic) {
    return 'hidden'
  }
  if (mic.props.onPressIn) {
    return 'hold'
  }
  return mic?.props.onPress ? 'toggle' : 'inert'
}

beforeEach(() => {
  renderer = null
  env.focused = true
  env.connected = false
  env.mode = 'hold'
  env.reads = 0
  env.foreground.clear()
  env.slowReply = Promise.resolve(null)
  env.deferReply = false
  env.enabled = true
  env.refuseRead = false
})

describe('the mic follows the host dictation mode', () => {
  it('reads it once the client of a cold route connects, not while it is down', async () => {
    await render()
    const readsWhileDown = env.reads
    env.connected = true
    await render()
    expect({ readsWhileDown, binding: micBinding() }).toEqual({
      readsWhileDown: 0,
      binding: 'hold'
    })
  })

  it('reads it again after a reconnect of the same client', async () => {
    env.connected = true
    await render()
    expect(micBinding()).toBe('hold')
    env.connected = false
    await render()
    env.mode = 'toggle'
    env.connected = true
    await render()
    expect(micBinding()).toBe('toggle')
  })

  it('ignores a reply from the connection that dropped', async () => {
    const answerOld = holdRead()
    env.connected = true
    await render()
    env.connected = false
    await render()
    env.slowReply = Promise.resolve(null)
    env.deferReply = false
    env.connected = true
    await render()
    // The host's answer before the drop, arriving after the reconnected client's own.
    await answerOld(setupReply('toggle', false))
    expect(micBinding()).toBe('hold')
  })

  it('reads it again when the app returns to the foreground, only while focused', async () => {
    env.connected = true
    await render()
    expect(micBinding()).toBe('hold')
    env.mode = 'toggle'
    await foreground()
    expect(micBinding()).toBe('toggle')
    env.focused = false
    await render()
    expect(env.foreground.size).toBe(0)
  })

  it('hides the mic and restores it on foreground refresh', async () => {
    env.connected = true
    env.enabled = false
    await render()
    expect(micBinding()).toBe('hidden')
    env.enabled = true
    await foreground()
    expect(micBinding()).toBe('hold')
  })

  it('drops a pending reply after focus is lost', async () => {
    const answer = holdRead()
    env.connected = true
    await render()
    env.focused = false
    await render()
    await answer(setupReply('hold', false))
    expect(micBinding()).toBe('toggle')
  })

  it('keeps the newest foreground reply when earlier refreshes finish late', async () => {
    const answer = holdRead()
    env.connected = true
    await render()
    env.deferReply = false
    env.mode = 'hold'
    await foreground()
    await answer(setupReply('toggle', false))
    expect(micBinding()).toBe('hold')
  })

  it('keeps disabled settings when a reconnect read fails', async () => {
    env.connected = true
    env.enabled = false
    await render()
    env.connected = false
    await render()
    env.refuseRead = true
    env.connected = true
    await render()
    expect(micBinding()).toBe('hidden')
  })

  it('keeps legacy controls when the host omits the enabled field', async () => {
    env.connected = true
    env.deferReply = true
    env.slowReply = Promise.resolve(rpcOk({ dictationMode: 'hold', models: [] }))
    await render()
    expect(micBinding()).toBe('hold')
  })
})
