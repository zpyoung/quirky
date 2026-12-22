import { act } from 'react'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { DiffComment } from '../../../src/shared/diff-comment-types'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import type { ReviewScreenState } from './mobile-diff-review-screen-model'
import type { ReviewSheetIntents } from './mobile-diff-review-sheets'
import {
  isMobileNativeChatInputStale,
  markMobileNativeChatInputStale,
  resetMobileNativeChatStaleInputForTests
} from './mobile-native-chat-stale-input'
import { useMobileDiffReviewSendActions } from './use-mobile-diff-review-send-actions'

type SendActions = ReturnType<typeof useMobileDiffReviewSendActions>

// Resolving `true`, which is what the pasteboard answers when it took the text: the seam reads
// that boolean, and a mock resolving `undefined` put every copy down the refusal arm unseen.
const clipboardMock = vi.hoisted(() => ({ setStringAsync: vi.fn() }))
vi.mock('expo-clipboard', () => clipboardMock)

function sendResponse(accepted: boolean) {
  return rpcOk({ send: { accepted } })
}

const COMMENT: DiffComment = {
  id: 'comment-1',
  worktreeId: 'wt-1',
  filePath: 'src/a.ts',
  lineNumber: 3,
  body: 'rename this',
  createdAt: 1,
  side: 'modified'
}

const LAUNCH_CAPABILITIES = [
  'agent.launch.v2',
  'agent.launch.replay.v1',
  'agent.launch.replay-required.v1'
]

function launchedReply(promptOutcome: 'handed-to-terminal' | 'not-delivered', warning?: string) {
  return rpcOk({
    outcome: { kind: 'terminal', handle: 'term-1' },
    worktreeId: 'wt-1',
    receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: 'd' },
    prompt: { delivery: 'submit', outcome: promptOutcome },
    ...(warning ? { warning } : {})
  })
}

// Answers the agent loader's reads and the launch, by method.
function launchClient(
  promptOutcome: 'handed-to-terminal' | 'not-delivered',
  launchReply: () => RpcResponse | Promise<RpcResponse> = () => launchedReply(promptOutcome)
) {
  return rpcTestClient((method) => {
    if (method === 'repo.list') {
      return rpcOk({ repos: [{ id: 'wt-1' }] })
    }
    if (method === 'settings.get') {
      return rpcOk({ settings: { defaultTuiAgent: 'codex' } })
    }
    if (method === 'preflight.detectAgents') {
      return rpcOk(['codex'])
    }
    return launchReply()
  })
}

const READY: ReviewScreenState = {
  kind: 'ready',
  status: { entries: [], conflictOperation: 'none' },
  branchCompare: null,
  comments: [COMMENT],
  reviewState: { version: 1, files: {} }
}

describe('useMobileDiffReviewSendActions', () => {
  let hook: MountedHook<undefined, SendActions>
  let setActionError: ReturnType<typeof vi.fn>
  let sheets: {
    openSheet: Mock<ReviewSheetIntents['openSheet']>
    closeSheet: Mock<ReviewSheetIntents['closeSheet']>
    updateSendSheet: Mock<ReviewSheetIntents['updateSendSheet']>
  }
  let saveCommentsAndReviewState: ReturnType<typeof vi.fn>
  let screenState: ReviewScreenState = READY

  beforeEach(() => {
    screenState = READY
    clipboardMock.setStringAsync.mockReset().mockResolvedValue(true)
    resetMobileNativeChatStaleInputForTests()
    setActionError = vi.fn()
    sheets = { openSheet: vi.fn(), closeSheet: vi.fn(), updateSendSheet: vi.fn() }
    saveCommentsAndReviewState = vi.fn().mockResolvedValue(undefined)
  })

  /** Without a client for the paths that reach none. */
  async function mount(client: RpcClient | null = null): Promise<void> {
    hook = await mountHookAsync(
      () =>
        useMobileDiffReviewSendActions({
          client,
          connState: 'connected',
          hostCapabilities: LAUNCH_CAPABILITIES,
          worktreeId: 'wt-1',
          screenState,
          setActionError,
          sheets,
          saveCommentsAndReviewState
        }),
      undefined
    )
  }

  async function sendToTerminal(): Promise<void> {
    await act(async () => {
      await hook.current.sendPromptToTerminal('terminal-1', [COMMENT])
    })
  }

  async function sendToNewAgent(client: RpcClient | null): Promise<void> {
    await mount(client)
    await act(async () => {
      await expect(hook.current.createTerminalAndSend([COMMENT])).resolves.toBeUndefined()
    })
  }

  it('copies the notes through the platform seam and says so', async () => {
    await mount()
    await act(async () => {
      await hook.current.copyNotes()
    })
    expect(clipboardMock.setStringAsync).toHaveBeenCalledOnce()
    expect(setActionError).toHaveBeenLastCalledWith('Review notes copied')
  })

  it('reports a refused copy instead of claiming it copied', async () => {
    // The pasteboard answering `false` is the case the seam exists to surface: on the web the verb
    // is refused when the route was not granted it, and the only caller is a floating promise.
    clipboardMock.setStringAsync.mockResolvedValue(false)
    await mount()
    await act(async () => {
      await hook.current.copyNotes()
    })
    expect(setActionError).toHaveBeenLastCalledWith('the clipboard did not accept this text')
  })

  it('heals a marked terminal BEFORE submitting the notes', async () => {
    const client = rpcTestClient(() => sendResponse(true))
    const { sendRequest } = client
    await mount(client)
    markMobileNativeChatInputStale('terminal-1')

    await sendToTerminal()

    expect(sendRequest).toHaveBeenCalledTimes(2)
    // Order matters: the Ctrl+U clear must land before the enter-carrying write,
    // or the orphaned paste is submitted with the notes.
    expect(sendRequest.mock.calls[0]?.[1]).toMatchObject({
      terminal: 'terminal-1',
      text: '\x15',
      enter: false
    })
    expect(sendRequest.mock.calls[1]?.[1]).toMatchObject({ terminal: 'terminal-1', enter: true })
    // The second call is the notes themselves, not another clear.
    expect(String(sendRequest.mock.calls[1]?.[1]?.text)).toContain('rename this')
    expect(isMobileNativeChatInputStale('terminal-1')).toBe(false)
    expect(setActionError).toHaveBeenCalledWith('Review notes sent')
  })

  it('does not submit when the heal reports the line is not safe', async () => {
    const client = rpcTestClient(() => sendResponse(false))
    const { sendRequest } = client
    await mount(client)
    markMobileNativeChatInputStale('terminal-1')

    await sendToTerminal()

    expect(setActionError).toHaveBeenLastCalledWith('Failed to send notes')
    // Only the failed clear — never the notes.
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest.mock.calls[0]?.[1]).toMatchObject({ text: '\x15', enter: false })
    expect(saveCommentsAndReviewState).not.toHaveBeenCalled()
    // Marker survives for the next attempt.
    expect(isMobileNativeChatInputStale('terminal-1')).toBe(true)
  })

  it('keeps the marker and skips the notes when the clear throws', async () => {
    const client = rpcTestClient(() => Promise.reject(new Error('offline')))
    const { sendRequest } = client
    await mount(client)
    markMobileNativeChatInputStale('terminal-1')

    await sendToTerminal()

    expect(setActionError).toHaveBeenLastCalledWith('Failed to send notes')
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(saveCommentsAndReviewState).not.toHaveBeenCalled()
    expect(isMobileNativeChatInputStale('terminal-1')).toBe(true)
  })

  it('sends an unmarked terminal with no extra RPC', async () => {
    const client = rpcTestClient(() => sendResponse(true))
    const { sendRequest } = client
    await mount(client)

    await sendToTerminal()

    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest.mock.calls[0]?.[0]).toBe('terminal.send')
    expect(sendRequest.mock.calls[0]?.[1]).toMatchObject({ terminal: 'terminal-1', enter: true })
    expect(saveCommentsAndReviewState).toHaveBeenCalledTimes(1)
    expect(setActionError).toHaveBeenCalledWith('Review notes sent')
    expect(sheets.closeSheet).toHaveBeenCalledWith('send')
  })

  it('only heals the terminal that was marked', async () => {
    const client = rpcTestClient(() => sendResponse(true))
    const { sendRequest } = client
    await mount(client)
    markMobileNativeChatInputStale('terminal-other')

    await sendToTerminal()

    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(isMobileNativeChatInputStale('terminal-other')).toBe(true)
  })

  it('still reports a rejected terminal.send after a successful heal', async () => {
    const client = rpcTestClient([sendResponse(true), sendResponse(false)])
    await mount(client)
    markMobileNativeChatInputStale('terminal-1')

    await sendToTerminal()

    expect(setActionError).toHaveBeenLastCalledWith('Terminal input is locked')
    expect(saveCommentsAndReviewState).not.toHaveBeenCalled()
  })

  it('reports a failed terminal.send response', async () => {
    const client = rpcTestClient(() => rpcFail('pane gone'))
    await mount(client)

    await sendToTerminal()

    expect(setActionError).toHaveBeenLastCalledWith('pane gone')
    expect(saveCommentsAndReviewState).not.toHaveBeenCalled()
  })

  it('sends each note once while a send waits, and lets a failed one go again', async () => {
    const second: DiffComment = { ...COMMENT, id: 'comment-2', body: 'second' }
    const replies: ReturnType<typeof deferredPromise<RpcResponse>>[] = []
    const client = rpcTestClient(() => {
      const reply = deferredPromise<RpcResponse>()
      replies.push(reply)
      return reply.promise
    })
    const { sendRequest } = client
    await mount(client)

    await act(async () => {
      void hook.current.sendPromptToTerminal('terminal-1', [COMMENT])
      void hook.current.sendPromptToTerminal('terminal-1', [COMMENT])
      void hook.current.sendPromptToTerminal('terminal-1', [COMMENT, second])
    })
    expect(sendRequest).toHaveBeenCalledTimes(2)
    expect(String(sendRequest.mock.calls[1]?.[1]?.text)).toContain('second')
    expect(String(sendRequest.mock.calls[1]?.[1]?.text)).not.toContain('rename this')

    await act(async () => replies[0]?.reject(new Error('Network down')))
    expect(setActionError).toHaveBeenLastCalledWith('Network down')
    await act(async () => {
      void hook.current.sendPromptToTerminal('terminal-1', [COMMENT])
    })
    expect(sendRequest).toHaveBeenCalledTimes(3)
  })

  it('starts a new agent with the notes through the host and marks them sent', async () => {
    const client = launchClient('handed-to-terminal')
    await sendToNewAgent(client)
    const launch = client.sendRequest.mock.calls.find(([method]) => method === 'agent.launchReplay')
    expect(launch?.[1]).toMatchObject({
      agent: 'codex',
      target: { kind: 'existing', worktree: 'id:wt-1' },
      prompt: { delivery: 'submit' },
      launchSource: 'notes_send'
    })
    expect(client.sendRequest.mock.calls.some(([method]) => method === 'terminal.send')).toBe(false)
    expect(saveCommentsAndReviewState).toHaveBeenCalledOnce()
    expect(setActionError).toHaveBeenLastCalledWith('Review notes sent')
  })

  it('keeps saying the notes were sent when the host adds a warning', async () => {
    await sendToNewAgent(
      launchClient('handed-to-terminal', () =>
        launchedReply('handed-to-terminal', 'the requested arguments were ignored.')
      )
    )
    expect(saveCommentsAndReviewState).toHaveBeenCalledOnce()
    expect(setActionError).toHaveBeenLastCalledWith(
      'Review notes sent. the requested arguments were ignored.'
    )
  })

  it('says it is waiting for the desktop instead of rejecting when there is no connection', async () => {
    await sendToNewAgent(null)
    expect(sheets.closeSheet).toHaveBeenCalledWith('send')
    expect(setActionError).toHaveBeenLastCalledWith('Waiting for desktop...')
  })

  it('keeps the notes unsent when the agent started without them', async () => {
    await sendToNewAgent(launchClient('not-delivered'))
    expect(saveCommentsAndReviewState).not.toHaveBeenCalled()
    expect(setActionError).toHaveBeenLastCalledWith(
      "The agent started, but the notes weren't sent. Use Copy Notes to paste them."
    )
  })

  it('shows a launch that did not start on the review screen instead of rejecting', async () => {
    await sendToNewAgent(
      launchClient('handed-to-terminal', () => rpcFail('Workspace not found', 'selector_not_found'))
    )
    expect(sheets.closeSheet).toHaveBeenCalledWith('send')
    expect(setActionError).toHaveBeenLastCalledWith('Workspace not found')
    expect(saveCommentsAndReviewState).not.toHaveBeenCalled()
  })

  it('starts one agent for a double tap and keeps notes written while it starts', async () => {
    const answer = deferredPromise<RpcResponse>()
    const client = launchClient('handed-to-terminal', () => answer.promise)
    await mount(client)
    let first: Promise<void> | undefined
    await act(async () => {
      first = hook.current.createTerminalAndSend([COMMENT])
      await hook.current.createTerminalAndSend([COMMENT])
    })
    expect(setActionError).toHaveBeenLastCalledWith('Starting an agent...')
    const written: DiffComment = { ...COMMENT, id: 'comment-2', body: 'written meanwhile' }
    screenState = { ...READY, comments: [COMMENT, written] }
    await hook.rerenderAsync(undefined)
    await act(async () => {
      answer.resolve(launchedReply('handed-to-terminal'))
      await first
    })
    expect(
      client.sendRequest.mock.calls.filter(([method]) => method === 'agent.launchReplay')
    ).toHaveLength(1)
    expect(saveCommentsAndReviewState).toHaveBeenCalledWith(
      [
        expect.objectContaining({ id: 'comment-1', sentAt: expect.any(Number) }),
        expect.not.objectContaining({ sentAt: expect.anything() })
      ],
      READY.reviewState
    )
    expect(saveCommentsAndReviewState.mock.calls[0]?.[0]?.[1]?.id).toBe('comment-2')
    expect(setActionError).toHaveBeenLastCalledWith('Review notes sent')
  })

  // The save rolls back to the screen it was created with, so a stale one would drop newer notes.
  it('marks the notes sent through the save of the latest render, not the one from the tap', async () => {
    const answer = deferredPromise<RpcResponse>()
    await mount(launchClient('handed-to-terminal', () => answer.promise))
    let first: Promise<void> | undefined
    await act(async () => {
      first = hook.current.createTerminalAndSend([COMMENT])
    })
    const tapTimeSave = saveCommentsAndReviewState
    saveCommentsAndReviewState = vi.fn().mockResolvedValue(undefined)
    await hook.rerenderAsync(undefined)
    await act(async () => {
      answer.resolve(launchedReply('handed-to-terminal'))
      await first
    })
    expect(tapTimeSave).not.toHaveBeenCalled()
    expect(saveCommentsAndReviewState).toHaveBeenCalledOnce()
  })
})
