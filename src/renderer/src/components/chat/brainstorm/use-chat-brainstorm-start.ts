import { useCallback } from 'react'
import { releaseStructuredDraftLaunch } from '@/lib/structured-agent-session-draft-launch'
import { retryStructuredAgentSessionLaunch } from '@/lib/structured-agent-session-launch'
import type { StructuredAgentSessionLaunchLifecycle } from '@/lib/structured-agent-session-launch-registry'
import { clearBrainstormPending } from './brainstorm-pending-launches'
import { useBrainstormLaunchStart } from './use-brainstorm-launch-start'

/**
 * The composer's brainstorm start for one chat tab. It creates a draft chat or relaunches a failed
 * one first, and once the brainstorm runs the tab no longer waits for a New brainstorm idea.
 */
export function useChatBrainstormStart(args: {
  tabId: string
  sessionId: string
  worktreeId: string | null
  fence: number | null
  launch: {
    draft: boolean
    starting: boolean
    lifecycle: StructuredAgentSessionLaunchLifecycle | null
  }
  start: (idea: string) => Promise<boolean>
}): (idea: string) => Promise<boolean> {
  const { tabId, sessionId, worktreeId, fence, launch, start } = args
  const { draft } = launch
  const startAndClearPending = useCallback(
    async (idea: string): Promise<boolean> => {
      const started = await start(idea)
      if (started) {
        clearBrainstormPending(tabId)
        clearBrainstormPending(sessionId)
      }
      return started
    },
    [sessionId, start, tabId]
  )
  const openChat = useCallback((): boolean => {
    if (worktreeId === null) {
      return false
    }
    return draft
      ? releaseStructuredDraftLaunch(worktreeId, sessionId) !== null
      : retryStructuredAgentSessionLaunch(worktreeId, sessionId)
  }, [draft, sessionId, worktreeId])
  return useBrainstormLaunchStart({
    fence,
    draft,
    starting: launch.starting,
    failed: launch.lifecycle === 'failed',
    openChat,
    start: startAndClearPending
  })
}
