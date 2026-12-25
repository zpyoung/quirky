import { useMemo } from 'react'
import { getAgentStatusEpochNow } from '@/lib/agent-status-epoch-clock'
import { getWorktreeIdsWithLiveAgent } from '@/lib/worktree-activity-state'
import { useAppStore } from '@/store'
import type { VisibleWorktreeOptions } from '../../compute-visible-worktrees'
import {
  getStructuredChatWorktreeIds,
  getVisibleWorktreeBrowserActivityTabs,
  getVisibleWorktreeTerminalActivityTabs
} from '../../visible-worktree-activity-inputs'
import { useSleepingSweepRetention } from './use-sleeping-sweep-retention'

const EMPTY_WORKTREE_ID_SET: ReadonlySet<string> = new Set()

type SleepingSweepInputs = Pick<
  VisibleWorktreeOptions,
  | 'tabsByWorktree'
  | 'ptyIdsByTabId'
  | 'browserTabsByWorktree'
  | 'worktreeIdsWithLiveAgent'
  | 'worktreeIdsWithStructuredChat'
  | 'sleepingSweepExemptWorktreeIds'
>

/** What "Hide sleeping" reads. While nothing hides sleeping rows it subscribes to no activity. */
export function useSleepingSweepInputs({
  enabled,
  readTabMaps = enabled
}: {
  enabled: boolean
  readTabMaps?: boolean
}): SleepingSweepInputs {
  const worktreesByRepo = useAppStore((s) => s.worktreesByRepo)
  const agentStatusEpoch = useAppStore((s) => (enabled ? s.agentStatusEpoch : 0))
  // Why: skip the clock entirely when the epoch is the opt-out sentinel, so a
  // sleeping-workspaces list cannot evict the sample the live lists share.
  const agentStatusNow = enabled ? getAgentStatusEpochNow(agentStatusEpoch) : 0
  const tabsByWorktree = useAppStore((s) =>
    readTabMaps ? getVisibleWorktreeTerminalActivityTabs(s.tabsByWorktree) : null
  )
  const ptyIdsByTabId = useAppStore((s) => (readTabMaps ? s.ptyIdsByTabId : null))
  const browserTabsByWorktree = useAppStore((s) =>
    enabled ? getVisibleWorktreeBrowserActivityTabs(s.browserTabsByWorktree) : null
  )
  const worktreeIdsWithStructuredChat = useAppStore((s) =>
    getStructuredChatWorktreeIds(
      !enabled,
      s.unifiedTabsByWorktree,
      s.structuredChatSleptAtByPaneKey
    )
  )

  // Why snapshot on agentStatusEpoch: update membership immediately without repainting on every hook ping.
  const worktreeIdsWithLiveAgent = useMemo(() => {
    // Keyed on the epoch, not `agentStatusNow`: two bumps in one millisecond
    // share a sample, so the timestamp alone would not re-key this memo.
    void agentStatusEpoch
    return enabled
      ? getWorktreeIdsWithLiveAgent(
          useAppStore.getState().agentStatusByPaneKey,
          tabsByWorktree,
          agentStatusNow
        )
      : EMPTY_WORKTREE_ID_SET
  }, [agentStatusEpoch, agentStatusNow, enabled, tabsByWorktree])
  const sleepingSweepExemptWorktreeIds = useSleepingSweepRetention({
    enabled,
    worktreesByRepo,
    tabsByWorktree,
    ptyIdsByTabId,
    browserTabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat
  })
  return useMemo(
    () => ({
      tabsByWorktree,
      ptyIdsByTabId,
      browserTabsByWorktree,
      worktreeIdsWithLiveAgent,
      worktreeIdsWithStructuredChat,
      sleepingSweepExemptWorktreeIds
    }),
    [
      browserTabsByWorktree,
      ptyIdsByTabId,
      sleepingSweepExemptWorktreeIds,
      tabsByWorktree,
      worktreeIdsWithLiveAgent,
      worktreeIdsWithStructuredChat
    ]
  )
}
