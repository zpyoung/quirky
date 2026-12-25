import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from '../transport/types'

const acceptSend = vi.fn()
const captureSendOrigin = vi.fn()
const clearDraftForSend = vi.fn()
const restoreRejectedDraft = vi.fn()
const holdUnconfirmedSend = vi.fn()

const viewMode = { isTabChatView: (_tabId: string) => true }
const sessionState = { messages: [] as unknown[], status: 'ready', transcriptLoading: false }
const structuredSendWithOutcome = vi.fn()
const structuredCancel = vi.fn()
const structuredCancelPrompt = vi.fn(async () => true)
const structuredRespondPermission = vi.fn(async () => true)
const structuredRespondQuestion = vi.fn(async () => true)
const structuredSetOption = vi.fn(async () => true)
const structuredInvokeOption = vi.fn(async () => true)
const structuredOptionSnapshot: SessionOptionDescriptor[] = [
  {
    id: 'model',
    label: 'Model',
    category: 'model',
    kind: {
      type: 'select',
      currentValue: 'gpt-fast',
      choices: [{ value: 'gpt-fast', label: 'GPT Fast' }]
    },
    valueSource: 'reported',
    transport: 'agent-session',
    settable: true
  }
]
const structuredOptionSurface = {
  getSnapshot: () => structuredOptionSnapshot,
  setOption: async () => ({ snapshot: structuredOptionSnapshot }),
  invokeAction: async () => ({ snapshot: structuredOptionSnapshot }),
  subscribe: () => () => {}
}
const structuredPermission = {
  title: 'Allow Bash?',
  detail: 'rm -rf build',
  options: [
    { label: 'Allow once', send: 'allow-once' },
    { label: 'Deny', send: 'deny' }
  ]
}
const structuredQuestion = {
  question: 'Pick destination',
  options: ['Choice A', 'Choice B'],
  allowOther: true,
  optionTokens: ['choice-a', 'choice-b']
}
const structuredActivity = { isWorking: false, turnId: null as string | null }
const structuredSessionState = {
  messages: [] as unknown[],
  status: 'ready',
  transcriptLoading: false,
  error: undefined,
  hasMore: false,
  loadingEarlier: false,
  loadEarlier: vi.fn()
}
const draftsArgs: Record<string, unknown>[] = []
const promptsState = {
  permission: null as unknown,
  question: null as unknown,
  detectedAsk: null as unknown,
  ask: null as unknown
}

// Each composed session hook is mocked so this isolates the send seam (outcome -> drafts).
vi.mock('./use-mobile-session-view-mode', () => ({
  useMobileSessionViewMode: () => ({
    isTabChatView: (tabId: string) => viewMode.isTabChatView(tabId),
    setTabView: vi.fn(),
    toggleTabChatView: vi.fn()
  })
}))
vi.mock('./use-mobile-native-chat-session', () => ({
  useMobileNativeChatSession: () => sessionState
}))
vi.mock('./use-mobile-structured-agent-session', () => ({
  useMobileStructuredAgentSession: () => ({
    session: structuredSessionState,
    ...structuredActivity,
    turnIndicator: { thinking: false, activityText: null, stopping: false },
    queued: { cards: [], send: vi.fn(), delete: vi.fn(), edit: vi.fn() },
    sendWithOutcome: structuredSendWithOutcome,
    acceptsImages: false,
    cancel: structuredCancel,
    cancelPrompt: structuredCancelPrompt,
    permission: structuredPermission,
    question: structuredQuestion,
    optionSnapshot: structuredOptionSnapshot,
    optionSurface: structuredOptionSurface,
    pendingOptionId: 'model',
    respondPermission: structuredRespondPermission,
    respondQuestion: structuredRespondQuestion,
    setStructuredOption: structuredSetOption,
    invokeStructuredOption: structuredInvokeOption
  })
}))
vi.mock('./use-mobile-native-chat-drafts', () => ({
  useMobileNativeChatDrafts: (args: Record<string, unknown>) => {
    draftsArgs.push(args)
    return {
      composerText: '',
      setComposerText: vi.fn(),
      pending: [],
      imagePreviewsByMessageId: {},
      captureSendOrigin,
      readSeededLaunchDraft: () => null,
      readSeededLaunchDraftSeed: () => null,
      clearDraftForSend,
      restoreRejectedDraft,
      acceptSend,
      holdUnconfirmedSend
    }
  }
}))
vi.mock('./use-mobile-native-chat-prompts', () => ({
  useMobileNativeChatPrompts: () => promptsState
}))
const answerSendArgs: { streamIdentity?: string }[] = []
vi.mock('./use-mobile-native-chat-answer-send', () => ({
  useMobileNativeChatAnswerSend: (args: { streamIdentity?: string }) => {
    answerSendArgs.push(args)
    return { answerAsk: vi.fn(), cancelPending: vi.fn() }
  }
}))
vi.mock('./mobile-native-chat-permission-send', () => ({
  useMobileNativeChatPermissionSend: () => vi.fn()
}))
vi.mock('./use-mobile-native-chat-stop', () => ({
  useMobileNativeChatStop: () => vi.fn()
}))
vi.mock('./use-mobile-native-chat-file-search', () => ({
  useMobileNativeChatFileSearch: () => ({ nativeChatFilePaths: [], loadNativeChatFiles: vi.fn() })
}))
// Partial: the stale-input heal must read the real timeout constant.
vi.mock('./mobile-native-chat-send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./mobile-native-chat-send')>()),
  sendMobileNativeChatMessageWithOutcome: vi.fn()
}))

import { sendMobileNativeChatMessageWithOutcome } from './mobile-native-chat-send'
import {
  isMobileNativeChatInputStale,
  markMobileNativeChatInputStale,
  resetMobileNativeChatStaleInputForTests
} from './mobile-native-chat-stale-input'
import { useMobileNativeChatController } from './use-mobile-native-chat-controller'
import type { MobileNativeChatStatus } from './use-mobile-native-chat-session'
import { mobileNativeChatPromptDismissals } from './mobile-native-chat-prompt-dismissals'
import { structuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'

const sendWithOutcome = vi.mocked(sendMobileNativeChatMessageWithOutcome)

const ORIGIN = {
  draftKey: 'h\0w\0tab-1',
  draftEditGeneration: 0,
  pendingKey: 'h\0w\0tab-1\0session-1',
  normalizedText: 'look',
  baselineOccurrences: 0,
  baselineTailMessageId: null,
  baselineResolved: true,
  sentAt: 0
}

const ACCEPTED = rpcOk({ send: { accepted: true } })
const REFUSED = rpcOk({ send: { accepted: false } })
const CTRL_U = { text: '\x15', enter: false }
const client = rpcTestClient(() => ACCEPTED)
const onSendError = vi.fn()
const onSendResolved = vi.fn()

type ControllerArgs = Parameters<typeof useMobileNativeChatController>[0]
type Props = {
  connState?: ConnectionState
  tab?: { id: string } & Record<string, unknown>
  activeHandle?: string | null
  inputLeaseReady?: boolean
  hostSupport?: ControllerArgs['agentSessionHostSupport']
}

function mountController(props: Props = {}) {
  return mountHook(
    ({ connState = 'connected', tab, activeHandle = 'term-1', ...rest }: Props) =>
      useMobileNativeChatController({
        client,
        connState,
        hostId: 'h',
        worktreeId: 'w',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each fixture tab carries the fields the controller reads for its type.
        activeSessionTab: (tab ?? null) as ControllerArgs['activeSessionTab'],
        activeSessionTabId: tab?.id ?? 'tab-1',
        activeHandleRef: { current: activeHandle },
        deviceTokenRef: { current: null },
        nativeChatTranscriptIsLocalReadable: true,
        nativeChatInputLeaseReady: rest.inputLeaseReady ?? true,
        agentSessionHostSupport: rest.hostSupport ?? null,
        onSendError,
        onSendResolved
      }),
    props
  )
}

/** Runs one controller action inside act and returns what it resolved to. */
async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
  let result: T | undefined
  await act(async () => {
    result = await action()
  })
  return result
}

/** Props for a structured chat tab running `agent`. */
function structuredTab(agent: string): Props {
  const tab = {
    type: 'agent-session',
    id: 'agent-tab-1',
    title: 'Chat',
    sessionId: 'session-structured',
    agent,
    isActive: true
  }
  return { tab, activeHandle: null, inputLeaseReady: false }
}

describe('useMobileNativeChatController handleNativeChatSend', () => {
  let hook: ReturnType<typeof mountController>
  const send = (text: string, images?: string[]) =>
    run(() => hook.current.handleNativeChatSend(text, images))
  const cancelAsk = () => run(() => hook.current.handleNativeChatCancelAsk())

  beforeEach(() => {
    vi.clearAllMocks()
    client.sendRequest.mockResolvedValue(ACCEPTED)
    resetMobileNativeChatStaleInputForTests()
    captureSendOrigin.mockReturnValue(ORIGIN)
    structuredSendWithOutcome.mockResolvedValue('accepted')
    sendWithOutcome.mockResolvedValue('accepted')
    hook = mountController()
  })

  it('leaves structured prompt cancellation unavailable on the legacy bridge lane', () => {
    expect(hook.current.handleNativeChatCancelPrompt).toBeUndefined()
  })

  it('clears an orphaned image paste before a question-card answer (#10228)', async () => {
    // The question card is wired straight to this send, bypassing the image hook.
    markMobileNativeChatInputStale('term-1')

    await expect(send('answer')).resolves.toBe(true)
    expect(client.sendRequest).toHaveBeenCalledTimes(2)
    for (const call of client.sendRequest.mock.calls) {
      expect(call[1]).toMatchObject({ terminal: 'term-1', ...CTRL_U })
    }
    expect(isMobileNativeChatInputStale('term-1')).toBe(false)
  })

  it('does not send when the healing clear is rejected, keeping the marker', async () => {
    markMobileNativeChatInputStale('term-1')
    client.sendRequest.mockResolvedValue(REFUSED)

    await expect(send('answer')).resolves.toBe(false)
    expect(sendWithOutcome).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledWith('Message not sent')
    expect(isMobileNativeChatInputStale('term-1')).toBe(true)
  })

  it('keeps the marker when Escape cancels an ask, which never submits the composer', async () => {
    markMobileNativeChatInputStale('term-1')

    await expect(cancelAsk()).resolves.toBe(true)
    // A live overlay would swallow the clear yet ack it, burning the marker.
    expect(client.sendRequest).not.toHaveBeenCalled()
    expect(isMobileNativeChatInputStale('term-1')).toBe(true)
  })

  it('retires a held failure banner when a card action is accepted', async () => {
    // The banner outlives the write that raised it, so card replies must clear it too.
    await cancelAsk()
    expect(onSendResolved).toHaveBeenCalled()

    onSendResolved.mockClear()
    sendWithOutcome.mockResolvedValue('rejected')
    await cancelAsk()
    expect(onSendResolved).not.toHaveBeenCalled()
  })

  it('threads the optimistic-echo image URIs into acceptSend on an accepted send', async () => {
    await expect(send('look', ['file:///a.jpg'])).resolves.toBe(true)
    expect(acceptSend).toHaveBeenCalledWith(ORIGIN, 'look', ['file:///a.jpg'])
    // A terminal-backed chat pastes images into the agent's own input.
    expect(hook.current.nativeChatAcceptsImages).toBe(true)
    expect(clearDraftForSend).toHaveBeenCalledWith(ORIGIN, 'look')
    expect(restoreRejectedDraft).not.toHaveBeenCalled()
  })

  it('routes structured agent-session sends away from terminal/nativeChat transports', async () => {
    hook.rerender(structuredTab('codex'))

    await expect(send('look')).resolves.toBe(true)
    expect(structuredSendWithOutcome).toHaveBeenCalledWith('look')
    expect(sendWithOutcome).not.toHaveBeenCalled()
    expect(client.sendRequest).not.toHaveBeenCalled()
    // A host that never advertised the status feed must not be asked for it.
    expect(client.subscribe).not.toHaveBeenCalled()
  })

  it('keeps the prefix of a message queued offline for when it goes out', async () => {
    const online = structuredTab('claude')
    hook.rerender({ ...online, connState: 'reconnecting' })
    await run(() =>
      hook.current.handleNativeChatSendWithOutcome(
        'check the build',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        '<ctx/>'
      )
    )
    expect(structuredSendWithOutcome).not.toHaveBeenCalled()
    expect(hook.current.nativeChatOutbox?.cards.map((card) => card.text)).toEqual([
      'check the build'
    ])

    await hook.rerenderAsync(online)

    expect(structuredSendWithOutcome).toHaveBeenCalledTimes(1)
    expect(structuredSendWithOutcome.mock.calls[0]?.[0]).toBe('<ctx/>\ncheck the build')
    expect(hook.current.nativeChatOutbox?.idle).toBe(true)
  })

  it("leaves a command the chat's own agent runs to its session, though Codex's host claims it", async () => {
    hook.rerender(structuredTab('opencode'))
    await send('/review')

    expect(structuredSendWithOutcome).toHaveBeenCalledWith('/review')
    // The structured session draws it; the drafts' text-matched echo is the terminal lane's.
    expect(acceptSend).not.toHaveBeenCalled()
    expect(restoreRejectedDraft).not.toHaveBeenCalled()
    // Its options report decides attach, not the built-in answer.
    expect(hook.current.nativeChatAcceptsImages).toBe(false)
  })

  it('separates structured working status from provider cancellation availability', async () => {
    const props = structuredTab('codex')
    structuredActivity.isWorking = true
    try {
      hook.rerender(props)
      expect(hook.current.nativeChatAgentWorking).toBe(true)
      expect(hook.current.nativeChatCanStop).toBe(false)
      // No turn to stop, so a card offers no X (a Pi dialog can open outside a turn).
      expect(hook.current.handleNativeChatCancelPrompt).toBeUndefined()
      structuredActivity.turnId = 'provider-turn'
      hook.rerender(props)
      expect(hook.current.nativeChatCanStop).toBe(true)
      expect(hook.current.handleNativeChatCancelPrompt).toEqual(expect.any(Function))
      // A host that stops what the chat has in flight takes Stop before a turn; a card still can't.
      structuredActivity.turnId = null
      hook.rerender({
        ...props,
        hostSupport: structuredAgentSessionHostSupport(['agent-session.conversation-stop.v1'])
      })
      expect(hook.current.nativeChatCanStop).toBe(true)
      expect(hook.current.handleNativeChatCancelPrompt).toBeUndefined()
    } finally {
      structuredActivity.isWorking = false
      structuredActivity.turnId = null
    }
  })

  it('exposes structured prompt cards and session options on structured tabs', async () => {
    hook.rerender(structuredTab('codex'))

    expect(hook.current.nativeChatPermission).toEqual(structuredPermission)
    expect(hook.current.nativeChatQuestion).toEqual(structuredQuestion)
    expect(hook.current.nativeChatSessionOptions).not.toBeNull()
    expect(hook.current.nativeChatSessionOptions?.controller.snapshot).toEqual(
      structuredOptionSnapshot
    )

    await expect(
      run(() => hook.current.handleNativeChatRespondPermission('allow-once'))
    ).resolves.toBe(true)
    expect(structuredRespondPermission).toHaveBeenCalledWith('allow-once')
    expect(sendWithOutcome).not.toHaveBeenCalled()

    await expect(run(() => hook.current.handleNativeChatQuestionAnswer('choice-a'))).resolves.toBe(
      true
    )
    expect(structuredRespondQuestion).toHaveBeenCalledWith('choice-a')
    expect(client.sendRequest).not.toHaveBeenCalled()

    await expect(
      run(() => hook.current.nativeChatSessionOptions!.controller.setOption('model', 'gpt-fast'))
    ).resolves.toBe(true)
    expect(structuredSetOption).toHaveBeenCalledWith('model', 'gpt-fast')
  })

  it('pre-clears separately for a text-only send but never for an image send', async () => {
    // The image path pastes behind its own Ctrl+U; a second clear would wipe the image.
    await send('answer')
    expect(client.sendRequest).toHaveBeenCalledWith(
      'terminal.send',
      expect.objectContaining(CTRL_U),
      expect.any(Object)
    )
    expect(sendWithOutcome).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ clearInputFirst: expect.anything() })
    )

    client.sendRequest.mockClear()
    await send('look', ['file:///a.jpg'])
    expect(client.sendRequest).not.toHaveBeenCalled()
    expect(sendWithOutcome).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'look' }))
    expect(sendWithOutcome.mock.calls.at(-1)?.[0]).not.toHaveProperty('clearInputFirst')
  })

  it('holds an unknown-outcome send without posting the optimistic echo', async () => {
    sendWithOutcome.mockResolvedValue('unknown')

    await expect(send('look', ['file:///a.jpg'])).resolves.toBe(true)
    expect(acceptSend).not.toHaveBeenCalled()
    expect(holdUnconfirmedSend).toHaveBeenCalledWith(ORIGIN, 'look', expect.any(Function))
    // Delivery-unknown usually means delivered — keep the composer clear.
    expect(clearDraftForSend).toHaveBeenCalledWith(ORIGIN, 'look')
    expect(restoreRejectedDraft).not.toHaveBeenCalled()
  })

  it('preserves the unknown outcome on the WithOutcome surface for paste-first callers', async () => {
    sendWithOutcome.mockResolvedValue('unknown')
    // Image sends heal a possibly-orphaned paste off this, so it must not collapse to 'sent'.
    await expect(
      run(() => hook.current.handleNativeChatSendWithOutcome('look', ['file:///a.jpg']))
    ).resolves.toBe('unknown')
    expect(holdUnconfirmedSend).toHaveBeenCalledWith(ORIGIN, 'look', expect.any(Function))
  })

  it('fails a send fast while the socket is down, before spending the heal budget', async () => {
    markMobileNativeChatInputStale('term-1')
    hook.rerender({ connState: 'connecting' })

    await expect(send('answer')).resolves.toBe(false)
    expect(client.sendRequest).not.toHaveBeenCalled()
    expect(sendWithOutcome).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledWith('Message not sent (disconnected)')
  })

  it('reports a rejected send and posts no echo', async () => {
    sendWithOutcome.mockResolvedValue('rejected')

    await expect(send('look', ['file:///a.jpg'])).resolves.toBe(false)
    expect(acceptSend).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledWith('Message not sent')
    expect(restoreRejectedDraft).toHaveBeenCalledWith(ORIGIN, 'look')
  })

  it('does not restore a rejected question answer into the composer', async () => {
    sendWithOutcome.mockResolvedValue('rejected')

    await expect(run(() => hook.current.handleNativeChatQuestionAnswer('1'))).resolves.toBe(false)
    expect(clearDraftForSend).not.toHaveBeenCalled()
    expect(restoreRejectedDraft).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledWith('Message not sent')
  })
})

describe('useMobileNativeChatController launch-draft wiring', () => {
  const launchDraft = 'https://github.com/o/r/issues/12'
  const chatTab = {
    type: 'terminal',
    id: 'tab-1',
    title: 'Claude',
    terminal: 'term-1',
    launchAgent: 'claude',
    launchDraft,
    launchDraftCreatedAt: 7,
    isActive: true
  }

  beforeEach(() => {
    draftsArgs.length = 0
    viewMode.isTabChatView = () => true
    sessionState.messages = []
    sessionState.status = 'ready'
    sessionState.transcriptLoading = false
  })

  it('forwards the tab launch draft and chat-active flag for a chat-resolved tab', () => {
    mountController({ tab: chatTab })

    expect(draftsArgs.at(-1)).toMatchObject({
      tabId: 'tab-1',
      launchDraft,
      launchDraftCreatedAt: 7,
      chatActive: true,
      transcriptLoading: false
    })
  })

  it('forwards the raw draft with chatActive false when the tab shows the terminal', () => {
    // Nulling the draft off-chat reads as a host retraction and declines the prefill for good.
    viewMode.isTabChatView = () => false
    mountController({ tab: chatTab })

    expect(draftsArgs.at(-1)).toMatchObject({ launchDraft, chatActive: false })
  })

  it('forwards the session hook’s transcriptLoading, not its status', () => {
    // 'working' masks 'loading' in status, so only the read-phase signal is honest.
    sessionState.status = 'working'
    sessionState.transcriptLoading = true
    mountController({ tab: chatTab })

    expect(draftsArgs.at(-1)).toMatchObject({ transcriptLoading: true })
  })

  it('forwards a null draft for a tab that publishes none', () => {
    mountController({ tab: { ...chatTab, launchDraft: undefined } })

    expect(draftsArgs.at(-1)).toMatchObject({ launchDraft: null, chatActive: true })
  })
})

describe('useMobileNativeChatController ask dismissal across a transcript reload', () => {
  let hook: ReturnType<typeof mountController>
  const PROMPT = { questions: [{ question: 'Which path?', multiSelect: false, options: [] }] }
  /** Mutable so a test can move tabs, or restart the agent into a new provider session. */
  const activeTab = { id: 'tab-1', sessionId: 'session-1' }
  const props = (): Props => ({
    tab: {
      type: 'terminal',
      id: activeTab.id,
      launchAgent: 'claude',
      agentStatus: { agentType: 'claude', providerSession: { id: activeTab.sessionId } }
    }
  })
  const step = () => hook.rerender(props())
  const setPrompt = (prompt: typeof PROMPT | null) =>
    Object.assign(promptsState, { ask: prompt, detectedAsk: prompt })
  const dismiss = () => {
    act(() => hook.current.dismissNativeChatAsk())
    expect(hook.current.nativeChatAsk).toBeNull()
  }

  /** Couples the transcript fields as the session hook does: loading is exactly 'loading', and
   *  `messages` is withheld until a read lands. `rows` is 0 when none ever has. */
  function setTranscript(status: MobileNativeChatStatus, rows = 1): void {
    sessionState.status = status
    sessionState.transcriptLoading = status === 'loading'
    sessionState.messages =
      status === 'ready' || status === 'error' ? Array.from({ length: rows }, () => ({})) : []
  }

  beforeEach(() => {
    mobileNativeChatPromptDismissals.clearForTests()
    viewMode.isTabChatView = () => true
    setTranscript('ready')
    setPrompt(PROMPT)
    hook = mountController(props())
  })

  afterEach(() => {
    setPrompt(null)
    setTranscript('ready', 0)
    viewMode.isTabChatView = () => true
    activeTab.id = 'tab-1'
    activeTab.sessionId = 'session-1'
  })

  it('scopes the dismissal to the tab it was taken on', () => {
    dismiss()

    // Another tab parked on a byte-identical question is a different pending prompt.
    activeTab.id = 'tab-2'
    step()

    expect(hook.current.nativeChatAsk).not.toBeNull()
  })

  it('shows a restarted session’s identical first question on the same tab', () => {
    // A restart, `/clear`, or resume swaps the provider session inside one tab.
    dismiss()

    activeTab.sessionId = 'session-2'
    setTranscript('loading')
    setPrompt(null)
    step()

    setTranscript('ready')
    setPrompt(PROMPT)
    step()

    expect(hook.current.nativeChatAsk).not.toBeNull()
  })

  it('retires the dismissal only on the ungated prompt, not the gated one', () => {
    // A card hidden by the paused gate is no evidence the sticky status prompt cleared.
    dismiss()

    promptsState.ask = null
    step()

    promptsState.ask = PROMPT
    step()

    expect(hook.current.nativeChatAsk).toBeNull()
  })

  it('keeps the dismissal while the re-subscribed transcript is still empty', () => {
    // Toggling views re-subscribes, so a transcript-derived ask reads null for a beat.
    expect(hook.current.nativeChatAsk).not.toBeNull()
    dismiss()

    // Chat -> terminal.
    viewMode.isTabChatView = () => false
    setPrompt(null)
    step()

    // Terminal -> chat: observable again, but the transcript read is in flight.
    viewMode.isTabChatView = () => true
    setTranscript('loading')
    step()

    setTranscript('ready')
    setPrompt(PROMPT)
    step()

    expect(hook.current.nativeChatAsk).toBeNull()
  })

  it('accepts an answer taken while the first transcript read is still in flight', () => {
    // A status-derived ask renders before any transcript lands.
    hook.unmount()
    setTranscript('loading')
    hook = mountController(props())

    expect(hook.current.nativeChatAsk).not.toBeNull()
    dismiss()
  })

  // The load-window guard must not swallow the genuine reset; an errored read that still reports
  // earlier rows is real evidence too.
  it.each<[string, MobileNativeChatStatus]>([
    ['still retires the dismissal once a settled transcript reports no prompt', 'ready'],
    ['retires the dismissal when a failed read still reports the last transcript', 'error']
  ])('%s', (_name, status) => {
    dismiss()

    setTranscript(status)
    setPrompt(null)
    step()

    setPrompt(PROMPT)
    step()

    expect(hook.current.nativeChatAsk).not.toBeNull()
  })

  // Each withholds `messages` with transcriptLoading already false, which says nothing of the agent.
  it.each<[string, MobileNativeChatStatus]>([
    ['keeps the dismissal while a dropped client empties the transcript', 'idle'],
    ['keeps the dismissal when the first read of a transcript errors', 'error'],
    ['keeps the dismissal while the tab has no provider session yet', 'waiting-session']
  ])('%s', (_name, status) => {
    dismiss()

    setTranscript(status, 0)
    setPrompt(null)
    step()

    setTranscript('ready')
    setPrompt(PROMPT)
    step()

    expect(hook.current.nativeChatAsk).toBeNull()
  })
})

describe('useMobileNativeChatController streaming scope', () => {
  let hook: ReturnType<typeof mountController>
  const workingTab = {
    type: 'terminal',
    id: 'tab-1',
    terminal: 'term-1',
    launchAgent: 'claude',
    agentStatus: {
      state: 'working',
      workingMode: undefined as 'monitoring' | undefined,
      agentType: 'claude',
      lastAssistantMessage: 'Partial reply',
      providerSession: { id: 'session-1' }
    },
    isActive: true
  }
  const step = () => hook.rerender({ tab: workingTab })

  beforeEach(() => {
    viewMode.isTabChatView = () => true
    workingTab.agentStatus.workingMode = undefined
    hook = mountController({ tab: workingTab })
  })

  afterEach(() => {
    viewMode.isTabChatView = () => true
  })

  it('holds the stream scope and liveness while the user peeks at the terminal', () => {
    expect(hook.current.showNativeChat).toBe(true)
    expect(hook.current.nativeChatAgentWorking).toBe(true)
    const scopeKey = hook.current.nativeChatStreamScopeKey
    expect(scopeKey).toContain('session-1')
    expect(hook.current.nativeChatStreamLive).toBe(true)

    viewMode.isTabChatView = () => false
    step()

    expect(hook.current.showNativeChat).toBe(false)
    expect(hook.current.nativeChatAgentWorking).toBe(false)
    expect(hook.current.nativeChatStreamScopeKey).toBe(scopeKey)
    expect(hook.current.nativeChatStreamLive).toBe(true)
  })

  it('treats passive monitoring as outside the foreground turn', () => {
    workingTab.agentStatus.workingMode = 'monitoring'
    step()

    expect(hook.current.nativeChatAgentWorking).toBe(false)
    expect(hook.current.nativeChatStreamLive).toBe(false)
    expect(hook.current.nativeChatStreamingText).toBeUndefined()
    expect(hook.current.nativeChatSessionOptions?.isWorking).toBe(false)
  })

  it('keeps the delayed-send route guard view-gated, unlike the stream scope', () => {
    const before = answerSendArgs.at(-1)?.streamIdentity
    expect(before).toBe(hook.current.nativeChatStreamScopeKey)

    viewMode.isTabChatView = () => false
    step()

    const after = answerSendArgs.at(-1)?.streamIdentity
    expect(after).not.toBe(before)
    expect(after).not.toContain('session-1')
    expect(hook.current.nativeChatStreamScopeKey).toBe(before)
  })
})
