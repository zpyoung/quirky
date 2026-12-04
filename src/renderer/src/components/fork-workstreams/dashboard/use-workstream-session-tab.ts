import { useMemo } from 'react'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { isStructuredTab } from '../../../../../shared/structured-agent-session-tab'
import { structuredAgentSessionTabId } from '../../../../../shared/structured-agent-session-projection'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { workspaceIdFromKey } from '../workstream-sidebar-rows'

/**
 * The tab record, host target and agent a workstream session's chat needs. The tab is hidden from
 * the home tab bar but still exists in the home workspace, and `ChatSession` reads its owner from it.
 */
export function useWorkstreamSessionTab(workstream: Workstream, sessionId: string | null) {
  const worktreeId = workspaceIdFromKey(workstream.home.workspaceKey)
  const tabId = sessionId ? structuredAgentSessionTabId(sessionId) : null
  const tab = useAppStore((state) =>
    tabId
      ? (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
          (candidate) => candidate.id === tabId && isStructuredTab(candidate)
        )
      : undefined
  )
  const owner = useAppStore((state) => (tab ? structuredAgentSessionOwnerForTab(state, tab) : null))
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  return { tab, target, agent: tab?.agentSessionAgent }
}
