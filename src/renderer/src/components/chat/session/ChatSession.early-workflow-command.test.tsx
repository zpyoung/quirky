// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as RuntimeRpcClient from '@/runtime/runtime-rpc-client'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import {
  refreshLocalRuntimeCapabilities,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/local-runtime-capabilities'
import {
  structuredAgentSessionDraftScopeKey,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-permission-modes-capability'
import { CHAT_WORKFLOW_CAPABILITY } from '../../../../../shared/plugins/chat-workflow'
import { WORKFLOW_COMMAND_HOLD_MS } from '../../../../../shared/plugins/workflow-command-hold'
import type { WorkflowRoute } from '../../../../../shared/rpc-contract/agent-session-workflow-params'
import { resetStructuredAgentSessionReadOwnersForTests } from '../../native-chat/structured-agent-session-read-owner'
import {
  FAKE_HOST_CAPABILITIES,
  fakeHost,
  historyPage,
  userRow
} from '../../native-chat/use-structured-agent-session-fake-host.test-support'
import type { ComposerProps } from '../composer/composer-types'
import { ChatSession } from './ChatSession'

const composer = vi.hoisted((): { current: ComposerProps | null } => ({ current: null }))

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcClient>()),
  runtimeEnvironmentSupportsCapability: async (_environmentId: string, capability: string) =>
    [CHAT_WORKFLOW_CAPABILITY, AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY].includes(
      capability
    )
}))
const remoteStream = vi.hoisted((): { end: () => void } => ({ end: () => {} }))
vi.mock('@/runtime/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: RuntimeClientTarget,
    _method: string,
    _params: unknown,
    { onClose }: { onClose: () => void }
  ) => {
    remoteStream.end = onClose
    return { unsubscribe: () => {} }
  }
}))
vi.mock('../composer/Composer', () => ({
  Composer: (props: ComposerProps) => {
    composer.current = props
    return null
  }
}))

const COMMAND = '/check-in Export a table'
const ROUTE: WorkflowRoute = {
  pluginKey: 'lab.check-in',
  generation: '1',
  revision: '1',
  workflow: {
    id: 'check-in',
    slashCommand: 'check-in',
    title: 'Check-in',
    handler: 'check-in',
    schemaVersion: 1,
    surfaces: ['composer', 'transcript'],
    tools: [{ id: 'ask', description: 'Ask', input: 'json' }]
  }
}
const CAPABILITIES = [...FAKE_HOST_CAPABILITIES, CHAT_WORKFLOW_CAPABILITY]

const HISTORY = [userRow('u1', 1, 'go')]

let sessions = 0

const REMOTE: RuntimeClientTarget = { kind: 'environment', environmentId: 'far' }

function chat(sessionId: string, target: RuntimeClientTarget = { kind: 'local' }) {
  return (
    <TooltipProvider>
      <ChatSession
        tabId="tab-1"
        sessionId={sessionId}
        target={target}
        agent="codex"
        isVisible
        isFocusedGroup
      />
    </TooltipProvider>
  )
}

const getStatus = vi.fn()

const reachRemote = (hostContactEpoch: number) =>
  act(async () =>
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([
        ['far', { status: null, checkedAt: hostContactEpoch, hostContactEpoch }]
      ])
    })
  )

/** An open chat whose host has yet to answer `withheld`. */
async function openChat(withheld = 'plugins.workflowCatalog', target?: RuntimeClientTarget) {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  fakeHost.start({
    items: HISTORY,
    capabilities: CAPABILITIES,
    answer: (method) =>
      method === withheld
        ? promise
        : method === 'plugins.workflowCatalog'
          ? [ROUTE]
          : method === 'agentSession.workflow.act'
            ? {}
            : undefined
  })
  if (withheld === 'status.get') {
    setLocalRuntimeCapabilitiesForTests(null)
    getStatus.mockReturnValue(promise)
    const { api } = window
    const runtime = { ...api.runtime, getStatus }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: new Proxy(api, {
        get: (bridge, property) =>
          property === 'runtime' ? runtime : Reflect.get(bridge, property)
      })
    })
  }
  sessions += 1
  const sessionId = `early-${sessions}`
  const view = render(chat(sessionId, target))
  if (withheld !== 'agentSession.history') {
    await screen.findByText('go')
  }
  return { ...view, sessionId, resolve, reject }
}

async function submit(text: string) {
  const settled = vi.fn()
  await act(async () => {
    void Promise.resolve(composer.current?.onSubmit(text, [])).then(settled)
  })
  return settled
}

const sends = () => fakeHost.calls('agentSession.send')
const starts = () => fakeHost.calls('agentSession.workflow.act')

describe('a command sent before the chat knows its workflows', () => {
  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    localStorage.clear()
  })

  it.each([
    ['its workflows', 'plugins.workflowCatalog', [ROUTE], undefined],
    ['what the host can do', 'status.get', { capabilities: CAPABILITIES }, undefined],
    ['the workflows of another computer', 'plugins.workflowCatalog', [ROUTE], REMOTE]
  ])('starts the workflow once the chat learns %s', async (_what, withheld, answer, target) => {
    const { resolve } = await openChat(withheld, target)
    const settled = await submit(COMMAND)
    expect(settled).not.toHaveBeenCalled()

    await act(async () => resolve(answer))

    await waitFor(() => expect(settled).toHaveBeenCalledWith(true))
    expect(starts()).toMatchObject([{ event: { kind: 'start', text: 'Export a table' } }])
    expect(sends()).toHaveLength(0)
  })

  it('asks a computer again once it is back, and a command waits for that answer too', async () => {
    await reachRemote(1)
    await openChat('none', REMOTE)
    await waitFor(() => expect(composer.current?.commands).toHaveLength(1))
    act(() => remoteStream.end())
    expect(composer.current?.commands).toHaveLength(0)

    const { promise, resolve } = Promise.withResolvers<unknown>()
    fakeHost.answer((method) =>
      method === 'plugins.workflowCatalog'
        ? promise
        : method === 'agentSession.workflow.act'
          ? {}
          : undefined
    )
    await reachRemote(2)
    const settled = await submit(COMMAND)
    expect(settled).not.toHaveBeenCalled()
    await act(async () => resolve([ROUTE]))

    await waitFor(() => expect(settled).toHaveBeenCalledWith(true))
    expect(starts()).toHaveLength(1)
    expect(sends()).toHaveLength(0)
  })

  it.each([
    ['this computer', undefined],
    ['another computer', REMOTE]
  ])(
    'starts the workflow once the chat on %s has a runtime, and only once',
    async (_on, target) => {
      const { sessionId, resolve } = await openChat('agentSession.history', target)
      await waitFor(() => expect(composer.current?.commands).toHaveLength(1))
      const settled = await submit(COMMAND)
      const again = await submit(COMMAND)
      expect(again).toHaveBeenCalledWith(false)

      // The loaded history mounts the composer again.
      await act(async () => resolve({ ok: true, page: historyPage(sessionId, HISTORY, false) }))

      await waitFor(() => expect(settled).toHaveBeenCalledWith(true))
      expect(starts()).toHaveLength(1)
      expect(sends()).toHaveLength(0)
    }
  )

  it('starts the workflow at once when a later answer follows a failed one', async () => {
    const { reject } = await openChat('status.get')
    await act(async () => reject(new Error('starting')))
    getStatus.mockResolvedValue({ capabilities: CAPABILITIES })
    await act(async () => void (await refreshLocalRuntimeCapabilities()))
    await waitFor(() => expect(composer.current?.commands).toHaveLength(1))

    const settled = await submit(COMMAND)

    await waitFor(() => expect(settled).toHaveBeenCalledWith(true))
    expect(starts()).toHaveLength(1)
  })

  it.each([
    [
      'replaces it',
      (sessionId: string) =>
        updateNativeChatComposerDraft(
          structuredAgentSessionDraftScopeKey(sessionId),
          { text: 'forget it, just say hi' },
          'immediate'
        )
    ],
    ['cancels it', () => composer.current?.cancelHeldCommand?.()]
  ])('never starts once the person %s', async (_what, change) => {
    const { sessionId, resolve } = await openChat()
    const settled = await submit(COMMAND)

    await act(async () => change(sessionId))
    expect(settled).toHaveBeenCalledWith(false)
    await submit('forget it, just say hi')
    await act(async () => resolve([ROUTE]))

    expect(starts()).toHaveLength(0)
    expect(JSON.stringify(sends())).not.toContain(COMMAND)
    expect(composer.current?.cancelHeldCommand).toBeUndefined()
  })

  it('leaves another command alone while the chat has no runtime', async () => {
    await openChat('agentSession.history')
    await waitFor(() => expect(composer.current?.commands).toHaveLength(1))

    expect(await submit('/review the diff')).toHaveBeenCalledWith(true)
  })

  it('goes out as text when it names none of them', async () => {
    const { resolve } = await openChat()
    await submit(COMMAND)
    await act(async () => resolve([]))

    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(JSON.stringify(sends())).toContain(COMMAND)
  })

  it('goes out as text when the host cannot list them', async () => {
    const { reject } = await openChat()
    await submit(COMMAND)
    await act(async () => reject(new Error('plugins are off')))

    await waitFor(() => expect(sends()).toHaveLength(1))
  })

  it.each([
    ['goes out as text', 'list them', 'plugins.workflowCatalog', 0, true],
    ['stays in the draft', 'load the chat', 'agentSession.history', 1, false]
  ])('%s when the host takes too long to %s', async (_end, _what, withheld, known, sent) => {
    await openChat(withheld)
    await waitFor(() => expect(composer.current?.commands).toHaveLength(known))
    vi.useFakeTimers()
    const settled = await submit(COMMAND)
    await act(() => vi.advanceTimersByTimeAsync(WORKFLOW_COMMAND_HOLD_MS - 1))
    expect(settled).not.toHaveBeenCalled()

    await act(() => vi.advanceTimersByTimeAsync(1))

    expect(settled).toHaveBeenCalledWith(sent)
    expect(sends()).toHaveLength(sent ? 1 : 0)
    expect(starts()).toHaveLength(0)
  })

  it('stays in its own chat’s draft when another chat takes the pane', async () => {
    const { rerender, resolve } = await openChat()
    const settled = await submit(COMMAND)

    rerender(chat('another'))
    await act(async () => resolve([ROUTE]))

    await waitFor(() => expect(settled).toHaveBeenCalledWith(false))
    expect([...sends(), ...starts()]).toHaveLength(0)
  })

  it('leaves a message without a slash alone', async () => {
    await openChat()
    await submit('ship it')
    expect(sends()).toHaveLength(1)
  })
})
