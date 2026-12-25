import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../transport/host-client-hooks', () => ({
  useDisconnectHostClient: () => () => {},
  useForceReconnect: () => null,
  useForgetHostClient: () => () => {},
  useHostClient: () => ({ client: null, clientId: null, state: 'disconnected' }),
  usePrimeHosts: () => () => {},
  useRefreshHostClient: () => () => {}
}))

import { mountTree } from '../../test-support/mounted-react'
import { RpcClientProvider } from '../../transport/client-context.web'
import { BRIDGE_PROTOCOL_VERSION } from './bridge-envelope'
import { BRIDGE_NATIVE_VERB_NAMES } from './bridge-native-verbs'
import { createFakeBridgePortPair, type BridgePortPair } from './bridge-port-pair-test-harness'
import type { BridgeRpcClient } from './bridge-rpc-client'
import { GRANTS, INIT, createPageClient } from './bridge-page-client-test-harness'
import {
  NATIVE_VERB_REASONS,
  NativeVerbError,
  useNativeVerbs,
  type NativeVerbs
} from './use-native-verbs'

const held: { verbs: NativeVerbs | null } = { verbs: null }

function Screen(): null {
  held.verbs = useNativeVerbs()
  return null
}

function mountOn(client: BridgeRpcClient): NativeVerbs {
  mountTree(
    <RpcClientProvider client={client}>
      <Screen />
    </RpcClientProvider>
  )
  const verbs = held.verbs
  if (verbs === null) {
    throw new Error('nothing mounted')
  }
  return verbs
}

async function mount(pair: BridgePortPair): Promise<NativeVerbs> {
  await pair.flush()
  return mountOn(pair.client)
}

async function mounted(options?: Parameters<typeof createFakeBridgePortPair>[0]) {
  const pair = createFakeBridgePortPair(options)
  return { pair, verbs: await mount(pair) }
}

function pageGranted(native: readonly string[]) {
  const page = createPageClient()
  page.deliver({ ...INIT, grants: { ...GRANTS, native: [...native] } })
  return { page, verbs: mountOn(page.client) }
}

beforeEach(() => {
  held.verbs = null
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a page calling a native verb', () => {
  it('writes through the shell and hears whether the pasteboard took it', async () => {
    const { pair, verbs } = await mounted()
    const written = verbs.writeClipboardText('copied')
    await pair.flush()
    await expect(written).resolves.toBe(true)
    expect(pair.rpc.requests).toEqual([])
  })

  it('reads through the shell', async () => {
    const { pair, verbs } = await mounted()
    const read = verbs.readClipboardText()
    await pair.flush()
    await expect(read).resolves.toBe('pasteboard')
    expect(pair.rpc.requests).toEqual([])
  })

  it('sends the verb as an ordinary request, which is why it settles like one', async () => {
    const { pair, verbs } = await mounted()
    void verbs.readClipboardText()
    await pair.flush()
    const sent = pair.toShell
      .map((json: string) => JSON.parse(json))
      .filter((frame: { type?: string }) => frame.type === 'request')
    expect(sent).toEqual([
      expect.objectContaining({ type: 'request', method: 'native.clipboard.read' })
    ])
  })
})

describe('a shell that granted no native verbs', () => {
  it('refuses before a frame is sent, so the call costs no in-flight slot', async () => {
    const { page, verbs } = pageGranted(['navigate'])
    expect(verbs.granted).toBe(false)
    const before = page.sent.length
    await expect(verbs.readClipboardText()).rejects.toThrow(/did not grant/)
    expect(page.sent).toHaveLength(before)
  })

  it('says so before it is called, so a caller can choose its own fallback', async () => {
    const { verbs } = await mounted()
    expect(verbs.granted).toBe(true)
  })
})

// the raw port stays private only while this member cannot reach a desktop method
describe('the native verb member on the client', () => {
  it('refuses a method outside the prefix instead of sending it to the desktop', async () => {
    const pair = createFakeBridgePortPair()
    await pair.flush()
    // @ts-expect-error a desktop method is not a native verb
    const sent = pair.client.callNativeVerb('worktree.list', { a: 1 })
    await expect(sent).rejects.toThrow(/not a native verb/)
    await pair.flush()
    expect(pair.rpc.requests).toEqual([])
  })
})

describe('a verb the shell refuses', () => {
  async function rejectionFrom(serveNativeVerb: () => Promise<unknown>): Promise<NativeVerbError> {
    const { pair, verbs } = await mounted({ serveNativeVerb })
    const read = verbs.readClipboardText().catch((error: unknown) => error)
    await pair.flush()
    const caught = await read
    if (!(caught instanceof NativeVerbError)) {
      throw new Error(`expected a NativeVerbError, got ${String(caught)}`)
    }
    return caught
  }

  it('names an out-of-scope mime as its own reason, without the handler message', async () => {
    const declined = Object.assign(new Error('image is not served by this build'), {
      code: 'native_verb_out_of_scope'
    })
    const error = await rejectionFrom(() => Promise.reject(declined))
    expect(error.reason).toBe('native_verb_out_of_scope')
    expect(error.message).not.toContain('image')
  })

  it('separates a device failure from an out-of-scope one, which is the point of the codes', async () => {
    const error = await rejectionFrom(() => Promise.reject(new Error('the pasteboard is gone')))
    expect(error.reason).toBe('native_verb_failed')
    expect(error.message).not.toContain('pasteboard')
  })

  it('answers a reason from the declared list for every arm a caller can reach', async () => {
    const reasons = [
      (await rejectionFrom(() => Promise.reject(new Error('x')))).reason,
      (await rejectionFrom(() => Promise.resolve({ value: 'a'.repeat(9 * 1024 * 1024) }))).reason,
      (await rejectionFrom(() => Promise.resolve({ nonsense: 1 }))).reason
    ]
    for (const reason of reasons) {
      expect(NATIVE_VERB_REASONS, reason).toContain(reason)
      expect(reason).not.toBe('unreported')
    }
    expect(reasons).toEqual(['native_verb_failed', 'reply-too-large', 'native_verb_result'])
  })

  it('names the grant when this side refused before sending', async () => {
    const { verbs } = pageGranted(['navigate'])
    await expect(verbs.readClipboardText()).rejects.toMatchObject({ reason: 'ungranted' })
  })
})

// delivered as a frame: only a shell newer than this build would send one
describe('a code this page has never heard of', () => {
  it('floors to unreported rather than crossing verbatim', async () => {
    const { page, verbs } = pageGranted(BRIDGE_NATIVE_VERB_NAMES)
    const read = verbs.readClipboardText().catch((error: unknown) => error)
    const sent = page.frames().filter((frame) => frame.type === 'request')
    const id = sent.at(-1)?.type === 'request' ? sent.at(-1)?.id : undefined
    if (id === undefined) {
      throw new Error('no request went out')
    }
    page.deliver({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'error',
      id,
      error: {
        category: 'BridgeNativeVerbRefusedError',
        code: 'native_verb_something_new',
        message: 'a verb from a later build',
        isRpcDeliveryUnknown: false
      }
    })
    const caught = await read
    expect(caught).toBeInstanceOf(NativeVerbError)
    expect(caught instanceof NativeVerbError && caught.reason).toBe('unreported')
  })
})

describe('a plugin panel an older app can’t open directly', () => {
  const panel = {
    pluginKey: 'quirky.code-intelligence',
    panelId: 'explorer',
    slotId: 'explorer-workspace',
    projectKey: 'project:app',
    resourceId: 'context:1'
  }

  it('opens the list of panels instead', async () => {
    const serveNativeVerb = vi.fn(async (_verb: string, params: unknown) => {
      if (JSON.stringify(params).includes('panelId')) {
        throw Object.assign(new Error('unknown key'), { code: 'native_verb_params' })
      }
      return { opened: true }
    })
    const { pair, verbs } = await mounted({ serveNativeVerb })
    const opened = verbs.openHostTool('plugins', panel)
    await pair.flush()
    await expect(opened).resolves.toBeUndefined()
    expect(serveNativeVerb.mock.calls.map(([, params]) => params)).toEqual([
      { tool: 'plugins', panel },
      { tool: 'plugins' }
    ])
  })

  it('opens nothing twice when the panel itself failed', async () => {
    const serveNativeVerb = vi.fn(() => Promise.reject(new Error('no sheet')))
    const { pair, verbs } = await mounted({ serveNativeVerb })
    const opened = verbs.openHostTool('plugins', panel).catch((error: unknown) => error)
    await pair.flush()
    await expect(opened).resolves.toMatchObject({ reason: 'native_verb_failed' })
    expect(serveNativeVerb).toHaveBeenCalledOnce()
  })
})

// pinned so a capability flag no screen reads has to be added here on purpose
describe('what the surface offers a screen', () => {
  it('carries no capability flag with nothing behind it', async () => {
    const { verbs } = await mounted()
    expect(Object.keys(verbs).sort()).toEqual([
      'canHandOffFile',
      'canNameMedia',
      'canOpenHostTool',
      'canOpenPdf',
      'canPickMedia',
      'canReadClipboardText',
      'canRecognizeSpeech',
      'canWriteClipboardText',
      'cancelFileHandoff',
      'cancelPdf',
      'granted',
      'handOffFile',
      'nameMedia',
      'openHostTool',
      'openPdf',
      'pickMedia',
      'readAudio',
      'readClipboardText',
      'readMedia',
      'releaseMedia',
      'speechCancel',
      'speechFinish',
      'speechRead',
      'speechStart',
      'speechStatus',
      'startAudio',
      'stopAudio',
      'writeClipboardText'
    ])
  })
})
