// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  Component,
  memo,
  StrictMode,
  Suspense,
  use,
  type ComponentType,
  type ReactNode
} from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import type { AgentDataValue } from '../../../../shared/agent-session-agent-data'
import { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } from '../../../../shared/consult/consult-capability'
import type { PluginChatViewProps } from '../../../../packages/plugin-sdk/chat-view'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/structured-agent-session-read-owner'
import { resetStructuredAgentSessionSendsForTests } from '../native-chat/structured-agent-session-message-sender'
import {
  FAKE_HOST_CAPABILITIES,
  approvalRow,
  fakeHost,
  journalRow,
  replyRow,
  userRow
} from '../native-chat/use-structured-agent-session-fake-host.test-support'
import type { ComposerProps } from '../chat/composer/composer-types'
import {
  ChatComposer,
  ChatHeader,
  ChatRequestCard,
  ChatSubagentList,
  ChatTimeline,
  useAgentData,
  useChatItems,
  useChatOptions,
  useChatRequests,
  useChatSend,
  useChatSubagents,
  useChatTurn
} from './chat-view-kit'
import { ChatViewKitProvider } from './ChatViewKitProvider'

const mocks = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn() }))

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})
vi.mock('@/runtime/runtime-rpc-subscribe', () => ({ subscribeRuntimeRpc: mocks.subscribe }))
vi.mock('../chat/composer/Composer', () => ({
  Composer: (props: ComposerProps) => (
    <div data-composer-mode="chat" data-scope={props.draftScopeKey}>
      <button type="button" onClick={() => void props.onSubmit('from the box', [])}>
        {props.idlePlaceholder ?? 'Send'}
      </button>
      <button type="button" onClick={() => void props.onSubmit('/debate @@fable tabs', [])}>
        Debate from the box
      </button>
    </div>
  )
}))

type Kit = {
  items: ReturnType<typeof useChatItems>
  turn: ReturnType<typeof useChatTurn>
  send: ReturnType<typeof useChatSend>
  requests: ReturnType<typeof useChatRequests>
  options: ReturnType<typeof useChatOptions>
  subagents: ReturnType<typeof useChatSubagents>
  data: ReturnType<typeof useAgentData>
}

let kit: Kit
let viewProps: PluginChatViewProps

function Hooks(): null {
  kit = {
    items: useChatItems(),
    turn: useChatTurn(),
    send: useChatSend(),
    requests: useChatRequests(),
    options: useChatOptions(),
    subagents: useChatSubagents(),
    data: useAgentData()
  }
  return null
}

function HooksView(props: PluginChatViewProps): React.JSX.Element {
  viewProps = props
  return <Hooks />
}

let sessions = 0

function open(
  View: ComponentType<PluginChatViewProps> = HooksView,
  { strict = false } = {}
): {
  sessionId: string
  unmount: () => void
} {
  sessions += 1
  const sessionId = `kit-${sessions}`
  const { unmount } = render(
    <TooltipProvider>
      <ChatViewKitProvider
        View={View}
        tabId="tab-1"
        sessionId={sessionId}
        target={{ kind: 'local' }}
        agent="codex"
        isVisible
        isFocusedGroup
      />
    </TooltipProvider>,
    strict ? { wrapper: StrictMode } : {}
  )
  return { sessionId, unmount }
}

async function ready(): Promise<void> {
  await waitFor(() => expect(fakeHost.subscribed()).toBe(true))
}

function datum(key: string, head: string, extra: Partial<AgentDataValue> = {}): AgentDataValue {
  return {
    key,
    format: 'text',
    payload: { head, byteLength: head.length, digest: head, truncated: false },
    updatedAt: 5,
    ...extra
  }
}

const RUNNING = { turnId: 'turn-1', state: 'running', userItemId: 'u1' } as const

const working = {
  items: [userRow('u1', 1, 'go'), journalRow('turn-1', 2, { kind: 'turn', ...RUNNING })],
  page: { working: true, latestTurn: { itemId: 'turn-1', observedAt: 1, turn: RUNNING } }
}

const subagentRow = journalRow('roster', 3, {
  kind: 'message',
  role: 'system',
  blocks: [
    {
      type: 'subagent',
      id: 'child',
      runId: 'run-1',
      groupId: 'turn-1',
      label: 'explorer',
      state: 'working'
    }
  ]
})

describe('the chat view kit', () => {
  beforeEach(() => {
    mocks.subscribe.mockReset()
    mocks.unsubscribe.mockReset()
    mocks.subscribe.mockImplementation(async () => ({ unsubscribe: mocks.unsubscribe }))
  })
  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    resetStructuredAgentSessionSendsForTests()
    localStorage.clear()
  })

  it('gives the view its chat and the items the journal holds', async () => {
    fakeHost.start({
      items: [
        userRow('u1', 1, 'the question'),
        journalRow('c1', 2, {
          kind: 'tool-call',
          name: 'Read',
          callId: 'call-1',
          input: { file_path: '/a' },
          state: 'completed',
          output: { head: 'contents', byteLength: 8, digest: 'd', truncated: false }
        }),
        journalRow('n1', 3, { kind: 'status', text: 'a note' }),
        replyRow('a1', 4, 'the answer'),
        { ...replyRow('child', 5, 'a subagent’s own words'), agentId: 'child' }
      ]
    })
    const { sessionId } = open()

    await waitFor(() => expect(kit.items.items).toHaveLength(4))
    expect(viewProps).toEqual({
      sessionId,
      isVisible: true,
      agent: { id: 'codex', name: 'Codex', fromPlugin: false }
    })
    expect(kit.items.items.map((item) => [item.kind, item.role, item.text])).toEqual([
      ['message', 'user', 'the question'],
      ['tool', undefined, undefined],
      ['status', undefined, 'a note'],
      ['message', 'assistant', 'the answer']
    ])
    expect(kit.items.items[1]?.tool).toEqual({
      callId: 'call-1',
      name: 'Read',
      state: 'done',
      input: { file_path: '/a' },
      output: 'contents'
    })
    expect(kit.items.hasOlder).toBe(false)
  })

  it('reads agent data, marking what was cut or does not parse', async () => {
    fakeHost.start({
      page: {
        agentData: [
          datum('status:a', 'ready'),
          datum('status:lines', 'one\ntwo', { format: 'lines' }),
          datum('tool:ok', '{"done":1}', { format: 'json' }),
          datum('tool:bad', '{"done":', { format: 'json' }),
          datum('tool:cut', '[1', {
            format: 'json',
            payload: { head: '[1', byteLength: 99, digest: 'x', truncated: true }
          }),
          datum('tool:cut-lines', 'one\ntw', {
            format: 'lines',
            payload: { head: 'one\ntw', byteLength: 99, digest: 'y', truncated: true }
          }),
          datum('tool:cut-text', 'lon', {
            payload: { head: 'lon', byteLength: 99, digest: 'z', truncated: true }
          })
        ]
      }
    })
    open()

    await waitFor(() => expect(kit.data).toHaveLength(7))
    expect(kit.data.map(({ key, value, truncated }) => [key, value, truncated])).toEqual([
      ['status:a', 'ready', false],
      ['status:lines', ['one', 'two'], false],
      ['tool:ok', { done: 1 }, false],
      ['tool:bad', '{"done":', true],
      ['tool:cut', '[1', true],
      ['tool:cut-lines', 'one\ntw', true],
      ['tool:cut-text', 'lon', true]
    ])
  })

  it('keeps a hook’s result, and its caller still, while an answer streams', async () => {
    const renders = { data: 0, send: 0, options: 0 }
    const held: { data?: unknown; send?: unknown } = {}
    const Data = memo(function Data() {
      renders.data += 1
      held.data = useAgentData('status:')
      return null
    })
    const Send = memo(function Send() {
      renders.send += 1
      held.send = useChatSend()
      return null
    })
    const Options = memo(function Options() {
      renders.options += 1
      useChatOptions()
      return null
    })
    fakeHost.start({
      ...working,
      page: { ...working.page, agentData: [datum('status:a', 'ready')] }
    })
    open(() => (
      <>
        <Data />
        <Send />
        <Options />
        <Hooks />
      </>
    ))
    await ready()
    await waitFor(() => expect(kit.options.model?.id).toBe('gpt-live'))
    const before = { ...renders }
    const data = held.data
    const send = held.send

    for (const [revision, text] of ['a', 'ab', 'abc'].entries()) {
      act(() => fakeHost.batch([{ ...replyRow('a1', 3, text), revision: revision + 1 }]))
      await waitFor(() => expect(kit.items.items.at(-1)?.text).toBe(text))
    }
    expect(renders).toEqual(before)

    act(() =>
      fakeHost.batch([], { agentDataChange: { set: [datum('tool:x', 'other')], removed: [] } })
    )
    await waitFor(() => expect(kit.data).toHaveLength(2))

    // Another prefix's value moved: the filtered list is the same list.
    expect(held.data).toBe(data)
    expect(held.send).toBe(send)
    expect(renders.send).toBe(before.send)
  })

  it('sends as the composer does: now, queued while working, or refused', async () => {
    fakeHost.start(working)
    open()
    await ready()
    await waitFor(() => expect(kit.turn.state).toBe('working'))

    await expect(kit.send.send('   ')).resolves.toBe('refused')
    let result: string | undefined
    await act(async () => {
      result = await kit.send.send('later')
    })
    expect(result).toBe('queued')
    await waitFor(() => expect(fakeHost.calls('agentSession.send')).toHaveLength(1))
    expect(JSON.stringify(fakeHost.calls('agentSession.send')[0])).toContain('queue-if-active')
    // The chat's one send is out, so the host takes no second.
    await act(async () => {
      result = await kit.send.send('again')
    })
    expect(result).toBe('refused')
  })

  it('sends at once while the agent is idle', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go')] })
    open()
    await ready()
    await waitFor(() => expect(kit.items.items).toHaveLength(1))

    let result: string | undefined
    await act(async () => {
      result = await kit.send.send('now')
    })

    expect(result).toBe('sent')
  })

  it('follows this client’s send but not a host wake in a view paired with an older host', async () => {
    fakeHost.start({
      items: [userRow('u1', 1, 'the question'), replyRow('a1', 2, 'the answer')],
      capabilities: []
    })
    open(() => (
      <>
        <Hooks />
        <ChatTimeline />
      </>
    ))
    await ready()
    await screen.findByText('the answer')
    const element = screen.getByRole('log').closest<HTMLElement>('[data-native-chat-scroll]')
    if (!element) {
      throw new Error('no transcript')
    }
    Object.defineProperty(element, 'clientHeight', { value: 200, configurable: true })
    Object.defineProperty(element, 'scrollHeight', { value: 500, configurable: true })
    element.scrollTop = 300
    fireEvent.scroll(element)
    element.scrollTop = 100
    fireEvent.scroll(element)

    Object.defineProperty(element, 'scrollHeight', { value: 900, configurable: true })
    act(() => fakeHost.batch([userRow('wake', 3, '<inbox-batch>new work</inbox-batch>')]))
    await waitFor(() => expect(kit.items.items.some((item) => item.id === 'wake')).toBe(true))
    expect(element.scrollTop).toBe(100)

    let result: string | undefined
    await act(async () => {
      result = await kit.send.send('merge them')
    })
    expect(result).toBe('sent')
    expect(element.scrollTop).toBe(900)

    Object.defineProperty(element, 'scrollHeight', { value: 1200, configurable: true })
    act(() =>
      fakeHost.batch([userRow('u2', 4, 'merge them'), replyRow('a2', 5, 'the merge was refused')])
    )
    await screen.findByText('the merge was refused')
    expect(element.scrollTop).toBe(1200)

    element.scrollTop = 100
    fireEvent.scroll(element)
    act(() => fakeHost.batch([replyRow('a3', 6, 'another answer')]))
    await screen.findByText('another answer')
    expect(element.scrollTop).toBe(100)
  })

  it('refuses a send and a pick in a chat that takes no message', async () => {
    fakeHost.start({
      answer: (method) =>
        method === 'agentSession.options'
          ? {
              models: [],
              current: {},
              peer: { name: 'fable', retired: false, peerKey: 'p', leadSessionId: 'lead' }
            }
          : undefined
    })
    open(() => (
      <>
        <ChatComposer />
        <Hooks />
      </>
    ))
    expect(await screen.findByText(/Read-only peer session/)).toBeInTheDocument()

    await expect(kit.send.send('hello')).resolves.toBe('refused')
    expect(fakeHost.calls('agentSession.send')).toEqual([])
  })

  it('stops the running turn and reads who started it', async () => {
    const started = { ...RUNNING, startedBy: 'agent' } as const
    fakeHost.start({
      items: [journalRow('turn-1', 2, { kind: 'turn', ...started })],
      page: { working: true, latestTurn: { itemId: 'turn-1', observedAt: 1, turn: started } }
    })
    open()
    await ready()
    await waitFor(() => expect(kit.turn.startedByAgent).toBe(true))

    await act(() => kit.turn.stop())

    await waitFor(() => expect(fakeHost.calls('agentSession.cancel')).toHaveLength(1))
  })

  it('answers a request the person could have answered, and no other', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go'), approvalRow('ask-1', 2)] })
    open()
    await ready()
    await waitFor(() => expect(kit.requests.requests).toHaveLength(1))
    expect(kit.turn.state).toBe('waiting')
    expect(kit.requests.requests[0]).toEqual({
      id: 'ask-1',
      kind: 'approval',
      title: 'Run the command?',
      detail: 'rm -rf build',
      questions: [
        {
          id: 'q1',
          prompt: 'Run the command?',
          choices: [
            { id: 'allow', label: 'Allow once' },
            { id: 'deny', label: 'Deny' }
          ],
          multiple: false,
          allowsText: false
        }
      ]
    })

    const allow = { answers: [{ questionId: 'q1', choiceIds: ['allow'] }] }
    await act(async () => {
      await kit.requests.answer('nope', allow)
      await kit.requests.answer('ask-1', { answers: [{ questionId: 'q1', choiceIds: ['root'] }] })
      await kit.requests.answer('ask-1', { answers: [] })
    })
    expect(fakeHost.calls('agentSession.respondToApproval')).toEqual([])

    await act(() => kit.requests.answer('ask-1', allow))
    expect(fakeHost.calls('agentSession.respondToApproval')[0]).toMatchObject({
      itemId: 'ask-1',
      optionId: 'allow'
    })
  })

  async function openConsultChat(
    answer?: (method: string) => unknown,
    capabilities = [...FAKE_HOST_CAPABILITIES, AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY]
  ): Promise<void> {
    fakeHost.start({ items: [userRow('u1', 1, 'go')], capabilities, ...(answer ? { answer } : {}) })
    open(() => (
      <>
        <ChatComposer />
        <Hooks />
      </>
    ))
    await ready()
    await waitFor(() => expect(kit.items.items).toHaveLength(1))
  }

  const tookConsult = (method: string): unknown =>
    method === 'agentSession.consult.ownerSend'
      ? { consultId: 'consult-1' }
      : method === 'agentSession.consult.debate.start'
        ? { debateId: 'debate-1' }
        : undefined

  async function send(text: string): Promise<string | undefined> {
    let result: string | undefined
    await act(async () => {
      result = await kit.send.send(text)
    })
    return result
  }

  it('starts a debate and consults a mentioned peer as the composer does', async () => {
    await openConsultChat(tookConsult)

    await expect(send('/debate @@fable tabs or spaces')).resolves.toBe('sent')
    await expect(send('ask @@fable about this')).resolves.toBe('sent')

    expect(fakeHost.calls('agentSession.consult.debate.start')).toMatchObject([
      { topic: 'tabs or spaces', peer: { kind: 'name', name: 'fable' } }
    ])
    expect(fakeHost.calls('agentSession.consult.ownerSend')).toMatchObject([
      { text: 'ask @@fable about this' }
    ])
    expect(fakeHost.calls('agentSession.send')).toEqual([])
  })

  it('refuses a malformed debate and a consult the host turns down', async () => {
    await openConsultChat((method) => {
      if (method === 'agentSession.consult.ownerSend') {
        throw new Error('no such peer')
      }
      return undefined
    })

    await expect(send('/debate tabs')).resolves.toBe('refused')
    await expect(send('ask @@fable about this')).resolves.toBe('refused')

    expect(fakeHost.calls('agentSession.consult.debate.start')).toEqual([])
    expect(fakeHost.calls('agentSession.send')).toEqual([])
  })

  it('routes a consult typed into the kit’s composer', async () => {
    await openConsultChat(tookConsult)

    fireEvent.click(screen.getByRole('button', { name: 'Debate from the box' }))

    await waitFor(() => expect(fakeHost.calls('agentSession.consult.debate.start')).toHaveLength(1))
    expect(fakeHost.calls('agentSession.send')).toEqual([])
  })

  it('sends the words to the agent where the host serves no consults', async () => {
    await openConsultChat(undefined, [...FAKE_HOST_CAPABILITIES])

    await expect(send('/debate @@fable tabs')).resolves.toBe('sent')

    expect(fakeHost.calls('agentSession.send')).toHaveLength(1)
  })

  it('checks an answer against the prompt, whatever the view did to the request', async () => {
    fakeHost.start({
      items: [
        userRow('u1', 1, 'go'),
        approvalRow('ask-1', 2),
        journalRow('ask-2', 3, {
          kind: 'approval',
          title: 'Sign it?',
          detail: null,
          options: [{ id: 'allow', label: 'Allow once' }],
          // SAFETY: a subject kind from a newer host, which the journal keeps.
          subject: { kind: 'signature' } as never,
          resolution: {
            state: 'pending',
            selectedOptionId: null,
            resolvedBy: null,
            resolvedAt: null
          }
        })
      ]
    })
    open()
    await ready()
    await waitFor(() => expect(kit.requests.requests).toHaveLength(2))
    const [known, newer] = kit.requests.requests

    known!.questions[0]!.choices.push({ id: 'root', label: 'As root' })
    newer!.questions[0]!.choices.push({ id: 'allow', label: 'Allow once' })
    await act(async () => {
      await kit.requests.answer('ask-1', { answers: [{ questionId: 'q1', choiceIds: ['root'] }] })
      await kit.requests.answer('ask-2', { answers: [{ questionId: 'q1', choiceIds: ['allow'] }] })
    })

    expect(fakeHost.calls('agentSession.respondToApproval')).toEqual([])
  })

  it('sets an option only to a value the chat offers, whatever the view added', async () => {
    fakeHost.start({
      answer: (method) =>
        method === 'agentSession.options'
          ? {
              models: [
                { id: 'm', label: 'M', isDefault: true, efforts: [], supportsFastMode: true }
              ],
              current: { model: 'm', fastMode: true },
              fastModeSupport: { supported: true }
            }
          : undefined
    })
    open()
    await ready()
    const fast = () => kit.options.options.find((option) => option.id === 'fastMode')
    await waitFor(() => expect(fast()?.value).toBe('true'))

    fast()!.choices.push({ id: 'sideways', label: 'Sideways' })
    await act(async () => {
      await kit.options.setOption('fastMode', 'sideways')
    })

    expect(fakeHost.calls('agentSession.setOption')).toEqual([])
  })

  it('opens only a run the chat lists, whatever the view did to the list', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go'), subagentRow] })
    const { sessionId } = open()
    await waitFor(() => expect(kit.subagents.subagents).toHaveLength(1))

    kit.subagents.subagents[0]!.runId = 'run-other'
    Array.prototype.push.call(kit.subagents.subagents, {
      id: 'made-up',
      name: 'made up',
      state: 'running',
      runId: 'run-made-up'
    })

    expect(kit.subagents.openTranscript('made-up').state).toBe('ended')
    act(() => void kit.subagents.openTranscript('child'))
    expect(mocks.subscribe.mock.calls.map((call) => call[2])).toEqual([
      { sessionId, runId: 'run-1' }
    ])
  })

  it('lists the options the chips offer and sets only an offered value', async () => {
    fakeHost.start({
      answer: (method) =>
        method === 'agentSession.setOption' ? { ok: true, value: {} } : undefined
    })
    open()
    await ready()
    await waitFor(() => expect(kit.options.model).toEqual({ id: 'gpt-live', label: 'GPT Live' }))
    expect(kit.options.options.find((option) => option.id === 'model')?.choices).toEqual([
      { id: 'gpt-live', label: 'GPT Live' },
      { id: 'gpt-fast', label: 'GPT Fast' }
    ])

    await act(async () => {
      await kit.options.setOption('nothing', 'x')
      await kit.options.setOption('model', 'gpt-unknown')
    })
    expect(fakeHost.calls('agentSession.setOption')).toEqual([])

    await act(async () => {
      await kit.options.setOption('model', 'gpt-fast')
    })
    expect(JSON.stringify(fakeHost.calls('agentSession.setOption'))).toContain('gpt-fast')
  })

  it('streams a subagent’s transcript until the view closes it or unmounts', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go'), subagentRow] })
    const { unmount, sessionId } = open()
    await waitFor(() => expect(kit.subagents.subagents).toHaveLength(1))
    expect(kit.subagents.subagents[0]).toMatchObject({
      id: 'child',
      name: 'explorer',
      state: 'running',
      runId: 'run-1'
    })
    expect(kit.subagents.openTranscript('nope').state).toBe('ended')
    expect(mocks.subscribe).not.toHaveBeenCalled()

    let transcript = kit.subagents.openTranscript('child')
    expect(transcript.state).toBe('loading')
    expect(mocks.subscribe).toHaveBeenCalledWith(
      { kind: 'local' },
      'agentSession.subscribeSubagentTranscript',
      { sessionId, runId: 'run-1' },
      expect.anything()
    )
    const before = kit.subagents
    act(() =>
      mocks.subscribe.mock.calls[0]?.[3].onEvent({
        type: 'entries',
        reset: true,
        messages: [{ role: 'assistant', text: 'found it' }]
      })
    )
    expect(kit.subagents).not.toBe(before)
    transcript = kit.subagents.openTranscript('child')
    expect(transcript).toMatchObject({
      state: 'live',
      messages: [{ role: 'assistant', text: 'found it' }]
    })
    expect(mocks.subscribe).toHaveBeenCalledTimes(1)

    act(() => transcript.close())
    await waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(1))

    act(() => void kit.subagents.openTranscript('child'))
    await act(async () => {})
    unmount()
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(2)
  })

  /** Mounts its children only once the run is listed, so their first draw opens it. */
  function OnceListed({ children }: { children: ReactNode }): ReactNode {
    return useChatSubagents().subagents.length > 0 ? children : null
  }

  function Reader(): React.JSX.Element {
    return <p>transcript {useChatSubagents().openTranscript('child').state}</p>
  }

  const liveFrame = { type: 'entries', reset: true, messages: [] }

  it('opens nothing for a first draw that throws', async () => {
    class Caught extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false }
      static getDerivedStateFromError() {
        return { failed: true }
      }
      render() {
        return this.state.failed ? <p>view failed</p> : this.props.children
      }
    }
    function Thrower(): never {
      useChatSubagents().openTranscript('child')
      throw new Error('view broke')
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    fakeHost.start({ items: [userRow('u1', 1, 'go'), subagentRow] })
    open(() => (
      <OnceListed>
        <Caught>
          <Thrower />
        </Caught>
      </OnceListed>
    ))

    await screen.findByText('view failed')
    await act(async () => {})
    expect(mocks.subscribe).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it('opens one stream for a first draw that suspends, once it finishes', async () => {
    let finish = (): void => {}
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    function Slow(): React.JSX.Element {
      const { openTranscript } = useChatSubagents()
      openTranscript('child')
      const { state } = openTranscript('child')
      use(gate)
      return <p>transcript {state}</p>
    }
    fakeHost.start({ items: [userRow('u1', 1, 'go'), subagentRow] })
    const { unmount } = open(() => (
      <OnceListed>
        <Suspense fallback={<p>view waiting</p>}>
          <Slow />
        </Suspense>
      </OnceListed>
    ))

    await screen.findByText('view waiting')
    expect(mocks.subscribe).not.toHaveBeenCalled()

    await act(async () => finish())
    await screen.findByText('transcript loading')
    expect(mocks.subscribe).toHaveBeenCalledTimes(1)
    act(() => mocks.subscribe.mock.calls[0]?.[3].onEvent(liveFrame))
    await screen.findByText('transcript live')

    unmount()
    await act(async () => {})
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('keeps one stream open through React’s double effects', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go'), subagentRow] })
    const { unmount } = open(
      () => (
        <OnceListed>
          <Reader />
        </OnceListed>
      ),
      { strict: true }
    )

    await screen.findByText('transcript loading')
    await act(async () => {})
    expect(mocks.subscribe).toHaveBeenCalledTimes(2)
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1)
    act(() => mocks.subscribe.mock.calls[1]?.[3].onEvent(liveFrame))
    await screen.findByText('transcript live')

    unmount()
    await act(async () => {})
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(2)
  })

  it('draws the chat from its pieces', async () => {
    fakeHost.start({
      items: [
        userRow('u1', 1, 'the question'),
        replyRow('a1', 2, 'the answer'),
        journalRow('turn-9', 3, {
          kind: 'turn',
          turnId: 't9',
          state: 'completed',
          startedBy: 'agent'
        }),
        // SAFETY: a kind from a newer host, which the journal keeps.
        journalRow('new', 4, { kind: 'hologram', text: 'beamed' } as never),
        approvalRow('ask-1', 5)
      ]
    })
    const answered = vi.fn()
    function Pieces(): React.JSX.Element {
      const { requests } = useChatRequests()
      const data = useAgentData()
      return (
        <>
          <ChatHeader title="Bolt chat" trailing={<span>trail {data.length}</span>} />
          <ChatTimeline />
          {requests.map((request) => (
            <div key={request.id} data-testid="card">
              <ChatRequestCard request={request} onAnswer={answered} />
            </div>
          ))}
          <ChatComposer above={<span>above the box</span>} placeholder="Ask Bolt" />
        </>
      )
    }
    const { sessionId } = open(Pieces)

    expect(await screen.findByText('the answer')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Bolt chat' })).toBeInTheDocument()
    expect(screen.getByText('trail 0')).toBeInTheDocument()
    const log = screen.getByRole('log')
    expect(log).toHaveTextContent('the question')
    expect(log).toHaveTextContent('Codex continued on its own')
    expect(log.querySelector('[data-chat-item-kind="hologram"]')).toHaveTextContent('beamed')
    expect(screen.getByText('above the box')).toBeInTheDocument()
    expect(document.querySelector('[data-scope]')).toHaveAttribute(
      'data-scope',
      `agent-session:${sessionId}`
    )

    const card = screen.getByTestId('card')
    fireEvent.click(card.querySelectorAll('button')[0]!)
    expect(answered).toHaveBeenCalledWith({
      answers: [{ questionId: 'q1', choiceIds: ['allow'] }]
    })
    expect(fakeHost.calls('agentSession.respondToApproval')).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Ask Bolt' }))
    await waitFor(() => expect(fakeHost.calls('agentSession.send')).toHaveLength(1))
  })

  it('lets a view draw an item itself and hands the rest to the default', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'mine'), replyRow('a1', 2, 'default')] })
    open(() => (
      <ChatTimeline
        renderItem={(item) => (item.role === 'user' ? <b>drawn by the view</b> : undefined)}
      />
    ))

    expect(await screen.findByText('default')).toBeInTheDocument()
    expect(screen.getByText('drawn by the view')).toBeInTheDocument()
    expect(screen.queryByText('mine')).toBeNull()
  })

  it('lists the running subagents and reports the one pressed', async () => {
    fakeHost.start({ items: [userRow('u1', 1, 'go'), subagentRow] })
    const opened = vi.fn()
    open(() => <ChatSubagentList onOpen={opened} />)

    fireEvent.click(await screen.findByRole('button', { name: /1 subagent/ }))
    fireEvent.click(screen.getByRole('button', { name: /explorer/ }))

    expect(opened).toHaveBeenCalledWith('child')
  })
})
