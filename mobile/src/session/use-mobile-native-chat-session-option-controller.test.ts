import { describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { useMobileNativeChatSessionOptionController } from './use-mobile-native-chat-session-option-controller'

describe('useMobileNativeChatSessionOptionController on a structured chat', () => {
  it("keeps the chat's /clear and /compact when its agent lists no models", () => {
    const hook = mountHook<void, ReturnType<typeof useMobileNativeChatSessionOptionController>>(
      () =>
        useMobileNativeChatSessionOptionController({
          activeChatStructured: true,
          activeSessionTabId: 'omp-tab',
          agent: 'omp',
          dispatchCommand: vi.fn(),
          hostId: 'host',
          isTabChatView: () => true,
          isWorking: false,
          reportedModel: null,
          // OMP's options read answers with no model list, so there is nothing to pick.
          structured: {
            conversationCommands: ['clear', 'compact'],
            snapshot: [],
            pendingId: null,
            setOption: vi.fn(),
            invokeAction: vi.fn()
          },
          toggleTabChatView: vi.fn(),
          worktreeId: 'worktree'
        }),
      undefined
    )
    expect(hook.current.nativeChatSessionOptions?.controller.conversationCommands).toEqual([
      'clear',
      'compact'
    ])
  })
})
