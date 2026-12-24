import type { Store } from './persistence'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { WorkspaceCleanupCandidate } from '../shared/workspace-cleanup'
import { LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import { worktreeIdentityKey } from '../shared/worktree/id'
import {
  dirtyEditorWorktreeIds,
  summaryHostId,
  withCleanupHostBlockers
} from './workspace-cleanup-host-evidence'
import { readWorkspaceCleanupTerminalActivity } from './workspace-cleanup-terminal-activity'
import { readWorkspaceCleanupHold } from './workspace-cleanup-holds'

/** Adds fresh host-owned loss protections; evidence for another host never earns a removal proof. */
export async function verifyWorkspaceCleanupRemovalCandidates(
  store: Store,
  runtime: QuirkyRuntimeService,
  candidates: WorkspaceCleanupCandidate[]
): Promise<WorkspaceCleanupCandidate[]> {
  const ps = await runtime.getWorktreePs(
    100_000,
    true,
    false,
    candidates
      .filter((candidate) => candidate.executionHostId === LOCAL_EXECUTION_HOST_ID)
      .map((candidate) => candidate.worktreeId)
  )
  if (ps.truncated) {
    throw new Error('Could not list every workspace for removal review.')
  }
  const verified: WorkspaceCleanupCandidate[] = []
  for (const candidate of candidates) {
    const summary = ps.worktrees.find(
      (row) =>
        row.worktreeId === candidate.worktreeId && summaryHostId(row) === LOCAL_EXECUTION_HOST_ID
    )
    if (!summary || candidate.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      verified.push(candidate)
      continue
    }
    const paneStates = new Map(summary.agents.map((agent) => [agent.paneKey, agent.state]))
    const activity = await readWorkspaceCleanupTerminalActivity(
      runtime,
      candidate.worktreeId,
      paneStates
    )
    const input = withCleanupHostBlockers(
      candidate,
      summary,
      summary.agents.some((agent) => agent.state !== 'done'),
      dirtyEditorWorktreeIds(store, runtime).has(worktreeIdentityKey(candidate.worktreeId))
    )
    const blockers = input.blockers.filter(
      (blocker) =>
        blocker !== 'avatar-held' ||
        activity !== 'idle' ||
        summary.agents.some((agent) => agent.state !== 'done') ||
        readWorkspaceCleanupHold(candidate.worktreeId, true) === 'avatar-held'
    )
    if (summary.workspaceKind === 'folder-workspace') {
      blockers.push('folder-repo')
    }
    if (summary.isMainWorktree) {
      blockers.push('main-worktree')
    }
    if (summary.isPinned) {
      blockers.push('pinned')
    }
    if (summary.removing || activity === 'unknown') {
      blockers.push('terminal-liveness-unknown')
    }
    if (activity === 'running') {
      blockers.push('running-terminal')
    }
    verified.push({
      ...candidate,
      fingerprint: JSON.stringify([
        candidate.fingerprint,
        summary.worktreeInstanceId ?? null,
        summary.lastActivityAt ?? null
      ]),
      blockers: [...new Set(blockers)],
      removalSafetyChecked: true
    })
  }
  return verified
}
