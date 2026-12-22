import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { useMobileFileTapHandlers } from './use-mobile-file-tap-handlers'

const push = vi.fn()

vi.mock('expo-router', () => ({ useRouter: () => ({ push }) }))

function ok(result: unknown) {
  return { ok: true, result, _meta: { runtimeId: 'runtime-1' } }
}

const missingFile = () => vi.fn(async () => ok({ exists: false, isDirectory: false }))

describe('useMobileFileTapHandlers', () => {
  beforeEach(() => {
    push.mockClear()
  })

  function createOptions(sendRequest: ReturnType<typeof vi.fn>) {
    return {
      client: { sendRequest },
      hostId: 'host-1',
      worktreeId: 'wt-1',
      worktreeName: 'Quirky',
      nativeChatSessionId: 'session-1',
      activeHandleRef: { current: 'terminal-1' as string | null },
      terminalCwdRef: { current: new Map([['terminal-1', '/repo/sub']]) },
      openBrowser: vi.fn(),
      fetchSessionTabs: vi.fn(async () => {}),
      getSessionTabs: () => [],
      getActiveSessionTabId: () => 'terminal-tab',
      getActiveSessionTabType: () => 'terminal',
      switchSessionTab: vi.fn(),
      scheduleDelayedAction: vi.fn(),
      reportChatTapFailure: vi.fn()
    }
  }

  const mount = (options: ReturnType<typeof createOptions>) =>
    mountHook<ReturnType<typeof createOptions>, ReturnType<typeof useMobileFileTapHandlers>>(
      useMobileFileTapHandlers,
      options
    )

  function chatResolution(pathText: string, tabId: string) {
    return [
      'files.resolveTerminalPath',
      {
        worktree: 'id:wt-1',
        pathText,
        crossWorkspace: true,
        nativeChatContext: { tabId, sessionId: 'session-1' }
      },
      { timeoutMs: 10_000 }
    ]
  }

  it('keeps handler identities stable across rerenders', () => {
    const options = createOptions(vi.fn())
    const hook = mount(options)
    const first = hook.current
    hook.rerender({ ...options })
    expect(hook.current.handleFileTap).toBe(first.handleFileTap)
    expect(hook.current.handleNativeChatFileTap).toBe(first.handleNativeChatFileTap)
  })

  it('dispatches through the latest options after a rerender', () => {
    const firstSendRequest = vi.fn()
    const firstOptions = createOptions(firstSendRequest)
    const hook = mount(firstOptions)

    const latestSendRequest = missingFile()
    hook.rerender({ ...firstOptions, client: { sendRequest: latestSendRequest } })
    hook.current.handleFileTap('terminal-1', 'index.ts', null, null)

    expect(firstSendRequest).not.toHaveBeenCalled()
    expect(latestSendRequest).toHaveBeenCalledTimes(1)
  })

  it('resolves terminal taps with the terminal handle and cwd', async () => {
    const sendRequest = missingFile()
    const hook = mount(createOptions(sendRequest))

    hook.current.handleFileTap('terminal-1', 'index.ts', null, null)
    await act(async () => {})

    expect(sendRequest).toHaveBeenCalledWith(
      'files.resolveTerminalPath',
      {
        worktree: 'id:wt-1',
        pathText: 'index.ts',
        terminal: 'terminal-1',
        cwd: '/repo/sub',
        crossWorkspace: true
      },
      { timeoutMs: 10_000 }
    )
  })

  it('ignores terminal taps from a non-active handle', () => {
    const sendRequest = vi.fn()
    const hook = mount(createOptions(sendRequest))

    hook.current.handleFileTap('terminal-2', 'index.ts', null, null)

    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('resolves chat taps against the worktree root and reports a miss', async () => {
    const sendRequest = missingFile()
    const options = createOptions(sendRequest)
    const hook = mount(options)

    hook.current.handleNativeChatFileTap('mobile/src/x.ts:12')
    await act(async () => {})

    expect(sendRequest).toHaveBeenCalledWith(...chatResolution('mobile/src/x.ts', 'terminal-tab'))
    expect(options.reportChatTapFailure).toHaveBeenCalledWith("Couldn't open mobile/src/x.ts:12")
  })

  it('lets structured chat file taps resolve without a backing terminal handle', async () => {
    const sendRequest = missingFile()
    const hook = mount({
      ...createOptions(sendRequest),
      activeHandleRef: { current: null },
      getActiveSessionTabId: () => 'agent-tab-1',
      getActiveSessionTabType: () => 'agent-session'
    })

    hook.current.handleNativeChatFileTap('src/app.ts')
    await act(async () => {})

    expect(sendRequest).toHaveBeenCalledWith(...chatResolution('src/app.ts', 'agent-tab-1'))
  })
})
