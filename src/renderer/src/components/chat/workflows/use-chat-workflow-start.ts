import { useCallback } from 'react'
import { releaseStructuredDraftLaunch } from '@/lib/structured-agent-session-draft-launch'
import { retryStructuredAgentSessionLaunch } from '@/lib/structured-agent-session-launch'
import type { StructuredAgentSessionLaunchLifecycle } from '@/lib/structured-agent-session-launch-registry'
import { clearWorkflowPending } from './workflow-pending-launches'
import { useWorkflowLaunchStart } from './use-workflow-launch-start'

/**
 * The composer's workflow start for one chat tab. It creates a draft chat or relaunches a failed
 * one first, and once the workflow runs the tab no longer waits for a New workflow idea.
 */
export function useChatWorkflowStart(args: {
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
        clearWorkflowPending(tabId)
        clearWorkflowPending(sessionId)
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
      ? releaseStructuredDraftLaunch(worktreeId, sessionId)
      : retryStructuredAgentSessionLaunch(worktreeId, sessionId)
  }, [draft, sessionId, worktreeId])
  return useWorkflowLaunchStart({
    fence,
    draft,
    starting: launch.starting,
    failed: launch.lifecycle === 'failed',
    openChat,
    start: startAndClearPending
  })
}
