import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { getAgentStatusEpochNow } from '@/lib/agent-status-epoch-clock'
import type { DashboardSnapshot } from '../../../../shared/dashboard-snapshot'
import { buildDashboardSnapshot } from './build-dashboard-snapshot'
import { createWorktreeAgentRowsCache } from './worktree-agent-rows-cache'
import { useHostStructuredAgentsVersion } from '@/lib/chat-provider-agents'
import { subscribeHostStructuredAgentAvailability } from '@/runtime/host-structured-agent-availability'

/**
 * Builds the dashboard snapshot directly from the live renderer store for the
 * in-window screen popover. The pop-out window can't read this store, so it
 * relays a serialized snapshot instead (useDashboardSnapshot); in-window there
 * is no relay, so we derive it here from the same builder the bridge uses.
 */
export function useLiveDashboardSnapshot(): DashboardSnapshot {
  const rowsCacheRef = useRef<ReturnType<typeof createWorktreeAgentRowsCache>>(undefined!)
  rowsCacheRef.current ??= createWorktreeAgentRowsCache()
  // Pi-Bolt eligibility reads host agent/availability caches outside the
  // store; an approval publishing there rebuilds the snapshot with them.
  const hostAgentsVersion = useHostStructuredAgentsVersion()
  const [hostAvailabilityTick, setHostAvailabilityTick] = useState(0)
  useEffect(
    () =>
      subscribeHostStructuredAgentAvailability(() => setHostAvailabilityTick((tick) => tick + 1)),
    []
  )
  const repos = useAppStore((s) => s.repos)
  const worktreesByRepo = useAppStore((s) => s.worktreesByRepo)
  const tabsByWorktree = useAppStore((s) => s.tabsByWorktree)
  const unifiedTabsByWorktree = useAppStore((s) => s.unifiedTabsByWorktree)
  const agentStatusByPaneKey = useAppStore((s) => s.agentStatusByPaneKey)
  const retainedAgentsByPaneKey = useAppStore((s) => s.retainedAgentsByPaneKey)
  const migrationUnsupportedByPtyId = useAppStore((s) => s.migrationUnsupportedByPtyId)
  const runtimeAgentOrchestrationByPaneKey = useAppStore(
    (s) => s.runtimeAgentOrchestrationByPaneKey
  )
  const terminalLayoutsByTabId = useAppStore((s) => s.terminalLayoutsByTabId)
  const ptyIdsByTabId = useAppStore((s) => s.ptyIdsByTabId)
  const runtimePaneTitlesByTabId = useAppStore((s) => s.runtimePaneTitlesByTabId)
  const acknowledgedAgentsByPaneKey = useAppStore((s) => s.acknowledgedAgentsByPaneKey)
  const hostedReviewCache = useAppStore((s) => s.hostedReviewCache)
  const prCache = useAppStore((s) => s.prCache)
  // Why: controls idle visibility and gates generated conversation names.
  const settings = useAppStore((s) => s.settings)
  const workspaceStatuses = useAppStore((s) => s.workspaceStatuses)
  // Why: each card carries the host-input profile its preview terminal keys
  // against, so the drawer must watch every slice that resolves an execution
  // host — exactly the set useDashboardPopoutBridge republishes on. Agent
  // activity alone cannot heal these: a board whose agents are idle never
  // rebuilds, so an SSH handshake or host swap would leave the preview encoding
  // bytes for the host the pty used to run on. All are low-frequency (each
  // writer bails out when nothing changed) next to agentStatusByPaneKey, which
  // already rebuilds this memo on every status ping.
  const detectedWorktreesByRepo = useAppStore((s) => s.detectedWorktreesByRepo)
  // Why: a folder workspace is not a git worktree — its host resolves through
  // these two instead of worktreesByRepo.
  const folderWorkspaces = useAppStore((s) => s.folderWorkspaces)
  const projectGroups = useAppStore((s) => s.projectGroups)
  const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
  const sshConnectionStates = useAppStore((s) => s.sshConnectionStates)
  const sshStateByEnvironment = useAppStore((s) => s.sshStateByEnvironment)
  const runtimeStatusByEnvironmentId = useAppStore((s) => s.runtimeStatusByEnvironmentId)
  const restoredRuntimeHostIdByWorkspaceSessionKey = useAppStore(
    (s) => s.restoredRuntimeHostIdByWorkspaceSessionKey
  )
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const runtimeEnvironmentCatalogHydrated = useAppStore((s) => s.runtimeEnvironmentCatalogHydrated)
  const removedRuntimeEnvironmentIds = useAppStore((s) => s.removedRuntimeEnvironmentIds)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeWorkspaceExecutionHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  const paneForegroundAgentByPaneKey = useAppStore((s) => s.paneForegroundAgentByPaneKey)
  const detectedAgentIds = useAppStore((s) => s.detectedAgentIds)
  const remoteDetectedAgentIds = useAppStore((s) => s.remoteDetectedAgentIds)
  const runtimeDetectedAgentIds = useAppStore((s) => s.runtimeDetectedAgentIds)
  // Why: freshness can flip a bucket without any backing map changing; the epoch
  // ticks on the freshness boundary so the memo re-derives stale-decayed cards.
  const agentStatusEpoch = useAppStore((s) => s.agentStatusEpoch)

  return useMemo(
    // Why: the freshness epoch keeps all renderer views on the same sampled time.
    () =>
      buildDashboardSnapshot(
        {
          repos,
          worktreesByRepo,
          tabsByWorktree,
          unifiedTabsByWorktree,
          agentStatusByPaneKey,
          retainedAgentsByPaneKey,
          migrationUnsupportedByPtyId,
          runtimeAgentOrchestrationByPaneKey,
          terminalLayoutsByTabId,
          ptyIdsByTabId,
          runtimePaneTitlesByTabId,
          acknowledgedAgentsByPaneKey,
          hostedReviewCache,
          prCache,
          settings,
          workspaceStatuses,
          detectedWorktreesByRepo,
          folderWorkspaces,
          projectGroups,
          sshTargetLabels,
          sshConnectionStates,
          sshStateByEnvironment,
          runtimeStatusByEnvironmentId,
          restoredRuntimeHostIdByWorkspaceSessionKey,
          runtimeEnvironments,
          runtimeEnvironmentCatalogHydrated,
          removedRuntimeEnvironmentIds,
          activeWorktreeId,
          activeWorkspaceExecutionHostId,
          paneForegroundAgentByPaneKey,
          detectedAgentIds,
          remoteDetectedAgentIds,
          runtimeDetectedAgentIds
        },
        getAgentStatusEpochNow(agentStatusEpoch),
        // Why: unchanged worktrees reuse their row pipeline; card assembly still runs
        // fresh against the review/host/status slices this memo subscribes to.
        { rowsCache: rowsCacheRef.current, rowsGeneration: agentStatusEpoch }
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      repos,
      worktreesByRepo,
      tabsByWorktree,
      unifiedTabsByWorktree,
      agentStatusByPaneKey,
      retainedAgentsByPaneKey,
      migrationUnsupportedByPtyId,
      runtimeAgentOrchestrationByPaneKey,
      terminalLayoutsByTabId,
      ptyIdsByTabId,
      runtimePaneTitlesByTabId,
      acknowledgedAgentsByPaneKey,
      hostedReviewCache,
      prCache,
      settings,
      workspaceStatuses,
      detectedWorktreesByRepo,
      folderWorkspaces,
      projectGroups,
      sshTargetLabels,
      sshConnectionStates,
      sshStateByEnvironment,
      runtimeStatusByEnvironmentId,
      restoredRuntimeHostIdByWorkspaceSessionKey,
      runtimeEnvironments,
      runtimeEnvironmentCatalogHydrated,
      removedRuntimeEnvironmentIds,
      activeWorktreeId,
      activeWorkspaceExecutionHostId,
      paneForegroundAgentByPaneKey,
      detectedAgentIds,
      remoteDetectedAgentIds,
      runtimeDetectedAgentIds,
      agentStatusEpoch,
      hostAgentsVersion,
      hostAvailabilityTick
    ]
  )
}
