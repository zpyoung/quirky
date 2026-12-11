// Type-only, so the cycle back through workspace-cleanup-filter-model erases at build.
import type { WorkspaceCleanupBrowseState } from './workspace-cleanup-browse-state'
import type { ExecutionHostId } from './execution-host'
import { getWorkspaceCleanupCandidateHostId } from './workspace-cleanup-host-identity'
import type { WorktreeAtRiskLocalFiles } from './worktree-at-risk-local-files'
import type { AutomationWorkspaceProvenance } from './worktree/types'
import { isFinalAutomationRunStatus, type AutomationRun } from './automations-types'

export const WORKSPACE_CLEANUP_CLASSIFIER_VERSION = 2
export const WORKSPACE_CLEANUP_ARCHIVED_IDLE_MS = 7 * 24 * 60 * 60 * 1000
export const WORKSPACE_CLEANUP_IDLE_MS = 30 * 24 * 60 * 60 * 1000

export type WorkspaceCleanupTier = 'ready' | 'review' | 'protected'

export type WorkspaceCleanupReason =
  | 'archived'
  | 'idle-clean'
  | 'merged'
  | 'unchanged'
  | 'automation-run'
  | 'orchestration-worker'

/** What HEAD holds beyond the workspace's base ref (worktree base, else project base, else repo default). */
export type WorkspaceCleanupMergeEvidence = {
  /** Merged review for the branch; `containsHead` when HEAD is its head or the provider confirmed it. */
  mergedReview?: {
    number: number
    provider: 'github'
    containsHead: boolean
  }
  /** Every change on HEAD is in the base: an ancestor, or Git proved a squash or rebase landed it. */
  headInDefaultBranch: boolean
  /** Commits on HEAD the base ref cannot reach. */
  aheadOfDefault: number
  /** Set only for a released orchestration worker's workspace: every change on HEAD is in its coordinator's branch. */
  headInCoordinatorBranch?: boolean
}

export type WorkspaceCleanupInactivityInput = {
  isArchived: boolean
  lastActivityAt: number
}

export type WorkspaceCleanupBlocker =
  | 'main-worktree'
  | 'folder-repo'
  | 'pinned'
  | 'active-workspace'
  | 'running-terminal'
  | 'terminal-liveness-unknown'
  | 'dirty-editor-buffer'
  | 'volatile-local-context'
  | 'recent-visible-context'
  | 'live-agent'
  | 'open-pr'
  | 'workstream-member'
  | 'avatar-held'
  | 'ssh-disconnected'
  | 'git-status-error'
  | 'dirty-files'
  | 'ignored-files'
  | 'unpushed-commits'
  | 'unknown-base'
  | 'dismissed'

export type WorkspaceCleanupDismissal = {
  worktreeId: string
  dismissedAt: number
  fingerprint: string
  classifierVersion: number
  // Why (STA-4343): `repoId::path` ids repeat across hosts, so ignoring one
  // host's row must not hide another host's. Optional: a dismissal persisted
  // before this field keeps its legacy id-only match.
  executionHostId?: ExecutionHostId
}

export type WorkspaceCleanupUIState = {
  dismissals: Record<string, WorkspaceCleanupDismissal>
  // Why optional: a host that predates the flat list still writes dismissals-only state.
  browse?: WorkspaceCleanupBrowseState
}

export type WorkspaceCleanupCandidate = {
  worktreeId: string
  repoId: string
  repoName: string
  connectionId: string | null
  executionHostId?: ExecutionHostId
  displayName: string
  branch: string
  path: string
  /** @deprecated Current renderers ignore this legacy verdict; retained for older paired clients. */
  tier: WorkspaceCleanupTier
  /** @deprecated Current renderers ignore this legacy verdict; retained for older paired clients. */
  selectedByDefault: boolean
  reasons: WorkspaceCleanupReason[]
  blockers: WorkspaceCleanupBlocker[]
  lastActivityAt: number
  createdAt?: number
  localContext: {
    terminalTabCount: number
    cleanEditorTabCount: number
    browserTabCount: number
    diffCommentCount: number
    newestDiffCommentAt: number | null
    retainedDoneAgentCount: number
  }
  git: {
    clean: boolean | null
    upstreamAhead: number | null
    upstreamBehind: number | null
    checkedAt: number | null
    /** Changed/untracked entries in `git status`; absent from older hosts. */
    dirtyFileCount?: number | null
    /** Host witness for the paths and file/index state reviewed for manual deletion. */
    dirtyFingerprint?: string
    /** Owner-issued proof of the reviewed checkout and its Git state. */
    removalReceipt?: string
    /** Exact HEAD commits absent from the owner's remote-tracking refs; null if unreadable, absent on older owners. */
    unpushedCommitCount?: number | null
    /** Internal runner evidence; permits only dropping a matching, still-missing registration. */
    prunableRegistrationHead?: string
    /** Absent when Git was not read or the base ref could not be resolved. */
    merge?: WorkspaceCleanupMergeEvidence
    /** Absent from older hosts, which never checked ignored files. */
    atRiskLocalFiles?: WorktreeAtRiskLocalFiles | null
  }
  fingerprint: string
}

export type WorkspaceCleanupScanArgs = {
  worktreeId?: string
  /** Non-destructive evidence refresh; bounded so one renderer cannot enqueue an unbounded scan. */
  worktreeIds?: string[]
  skipGitWorktreeIds?: string[]
  scanId?: string
  // Why: optional so an older client still receives the legacy suggestion-only
  // broad scan; only a client that renders the full list asks for every row.
  includeAllWorkspaces?: boolean
  /** Re-stat activity for targeted rows; removal preflight needs fresh, batched evidence scans do not. */
  refreshActivity?: boolean
}

export const WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT = 500

export type WorkspaceCleanupSnapshotPruneBatchArgs = {
  batchId: string
}

export type WorkspaceCleanupSnapshotPruneRecordArgs = WorkspaceCleanupSnapshotPruneBatchArgs & {
  worktreeId: string
  executionHostId?: ExecutionHostId
}

export type WorkspaceCleanupScanError = {
  repoId: string
  repoName: string
  message: string
  /** Optional for compatibility with older hosts that did not qualify scan errors. */
  executionHostId?: ExecutionHostId
}

export type WorkspaceCleanupScanResult = {
  scannedAt: number
  candidates: WorkspaceCleanupCandidate[]
  errors: WorkspaceCleanupScanError[]
}

export type WorkspaceCleanupScanProgress = WorkspaceCleanupScanResult & {
  scanId: string
  scannedWorktreeCount: number
  totalWorktreeCount: number
  candidateMode?: 'append' | 'snapshot'
}

export type WorkspaceCleanupDismissArgs = {
  dismissals: WorkspaceCleanupDismissal[]
  /** Removed worktrees' persisted dismissals are dead weight; prune them. */
  removedWorktreeIds?: string[]
  /** Exact dismissal keys to drop (Stop ignoring / Undo); host-qualified, so other hosts' rows stay ignored. */
  restoredDismissalKeys?: string[]
}

const LEGACY_WORKSPACE_CLEANUP_HARD_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'main-worktree',
  'folder-repo',
  'pinned',
  'active-workspace',
  'running-terminal',
  'terminal-liveness-unknown',
  'dirty-editor-buffer',
  'volatile-local-context',
  'live-agent',
  'recent-visible-context',
  'workstream-member',
  'avatar-held',
  'ssh-disconnected',
  'git-status-error',
  'dirty-files',
  'unpushed-commits',
  'unknown-base',
  'dismissed'
])

const WORKSPACE_CLEANUP_QUEUE_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'main-worktree',
  'folder-repo',
  'workstream-member',
  'avatar-held',
  'ssh-disconnected'
])

export const WORKSPACE_CLEANUP_FORCE_REMOVE_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> =
  new Set(['dirty-files', 'unpushed-commits', 'unknown-base'])

// Why (STA-4686): deleting the active workspace hands focus off like a sidebar delete, and a live
// agent gets an explicit stop confirmation at delete time, so both are plain labels here.
export const WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS: ReadonlySet<WorkspaceCleanupBlocker> =
  new Set(['dismissed'])

export function hasWorkspaceCleanupQueueBlocker(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers'>
): boolean {
  return candidate.blockers.some((blocker) => WORKSPACE_CLEANUP_QUEUE_BLOCKERS.has(blocker))
}

export function getWorkspaceCleanupCommitProtection(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'>
): 'unpushed' | 'unverified' | null {
  const { unpushedCommitCount, removalReceipt } = candidate.git
  if (unpushedCommitCount != null && unpushedCommitCount > 0) {
    return 'unpushed'
  }
  return unpushedCommitCount === 0 &&
    removalReceipt &&
    !candidate.blockers.includes('git-status-error') &&
    !candidate.blockers.includes('unpushed-commits') &&
    !candidate.blockers.includes('unknown-base')
    ? null
    : 'unverified'
}

export function canQueueWorkspaceCleanupCandidate(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'>
): boolean {
  return (
    !hasWorkspaceCleanupQueueBlocker(candidate) &&
    getWorkspaceCleanupCommitProtection(candidate) === null
  )
}

export function shouldForceWorkspaceCleanupRemoval(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'>
): boolean {
  return (
    candidate.git.clean !== true ||
    candidate.git.checkedAt === null ||
    candidate.blockers.some((blocker) => WORKSPACE_CLEANUP_FORCE_REMOVE_BLOCKERS.has(blocker))
  )
}

/** Rows the user must review before removal; ignored files never make git refuse, so they need no force. */
export function needsWorkspaceCleanupRemovalApproval(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'>
): boolean {
  return (
    shouldForceWorkspaceCleanupRemoval(candidate) || candidate.blockers.includes('ignored-files')
  )
}

function canSelectWorkspaceCleanupCandidate(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers' | 'git' | 'reasons'>
): boolean {
  return (
    candidate.reasons.length > 0 &&
    candidate.git.clean === true &&
    candidate.git.checkedAt !== null &&
    !candidate.blockers.some((blocker) => LEGACY_WORKSPACE_CLEANUP_HARD_BLOCKERS.has(blocker))
  )
}

type WorkspaceCleanupPolicyInput = Omit<WorkspaceCleanupCandidate, 'tier' | 'selectedByDefault'> &
  Partial<Pick<WorkspaceCleanupCandidate, 'tier' | 'selectedByDefault'>>

export function applyWorkspaceCleanupPolicy(
  candidate: WorkspaceCleanupPolicyInput
): WorkspaceCleanupCandidate {
  const canSelect = canSelectWorkspaceCleanupCandidate(candidate)
  const hasHardBlocker = candidate.blockers.some((blocker) =>
    LEGACY_WORKSPACE_CLEANUP_HARD_BLOCKERS.has(blocker)
  )
  const tier: WorkspaceCleanupTier = hasHardBlocker ? 'protected' : canSelect ? 'ready' : 'review'

  return {
    ...candidate,
    tier,
    selectedByDefault: tier === 'ready' && canSelect
  }
}

export function createWorkspaceCleanupFingerprint(args: {
  branch: string
  head: string
  gitClean: boolean | null
  lastActivityAt: number
  classifierVersion?: number
}): string {
  const version = args.classifierVersion ?? WORKSPACE_CLEANUP_CLASSIFIER_VERSION
  const lastActivityBucket = Math.floor((args.lastActivityAt || 0) / (24 * 60 * 60 * 1000))
  return [
    version,
    args.branch,
    args.head,
    args.gitClean === null ? 'unknown' : args.gitClean ? 'clean' : 'dirty',
    lastActivityBucket
  ].join('|')
}

export function getWorkspaceCleanupInactivityReasons(
  workspace: WorkspaceCleanupInactivityInput,
  scannedAt: number
): WorkspaceCleanupReason[] {
  const reasons: WorkspaceCleanupReason[] = []
  if (
    workspace.isArchived &&
    scannedAt - workspace.lastActivityAt >= WORKSPACE_CLEANUP_ARCHIVED_IDLE_MS
  ) {
    reasons.push('archived')
  }
  if (scannedAt - workspace.lastActivityAt >= WORKSPACE_CLEANUP_IDLE_MS) {
    reasons.push('idle-clean')
  }
  return reasons
}

/** HEAD's commits already live in the base, a merged review or the coordinator's branch, so removing it loses no commits. */
export function isWorkspaceCleanupHeadLanded(
  merge: WorkspaceCleanupMergeEvidence | undefined
): boolean {
  return (
    merge !== undefined &&
    (merge.headInDefaultBranch ||
      merge.mergedReview?.containsHead === true ||
      merge.headInCoordinatorBranch === true)
  )
}

/** A workspace a worker start created, whose worker was released, and whose commits already landed or live on a remote. */
export function getWorkspaceCleanupOrchestrationWorkerReasons(
  releasedWorker: boolean,
  merge: WorkspaceCleanupMergeEvidence | undefined,
  headOnRemote = false
): WorkspaceCleanupReason[] {
  return releasedWorker && (isWorkspaceCleanupHeadLanded(merge) || headOnRemote)
    ? ['orchestration-worker']
    : []
}

export function getWorkspaceCleanupMergeReasons(
  merge: WorkspaceCleanupMergeEvidence | undefined
): WorkspaceCleanupReason[] {
  if (!merge) {
    return []
  }
  // A Git-proved squash or rebase is a merge even when no review was cached for the branch.
  const merged =
    merge.mergedReview?.containsHead === true ||
    (merge.headInDefaultBranch && (merge.aheadOfDefault > 0 || merge.mergedReview !== undefined))
  if (merged) {
    return ['merged']
  }
  return merge.aheadOfDefault === 0 ? ['unchanged'] : []
}

export type WorkspaceCleanupAutomationRunLookup = (
  runId: string
) => Pick<AutomationRun, 'status' | 'terminalPtyId'> | undefined

/** The run that created this workspace is over and its automation no longer holds the run's terminal. */
export function getWorkspaceCleanupAutomationRunReasons(
  provenance: AutomationWorkspaceProvenance | undefined,
  findRun: WorkspaceCleanupAutomationRunLookup
): WorkspaceCleanupReason[] {
  if (!provenance) {
    return []
  }
  const run = findRun(provenance.automationRunId)
  return run && isFinalAutomationRunStatus(run.status) && !run.terminalPtyId
    ? ['automation-run']
    : []
}

/** Newest activity stamp Quirky itself persisted; 0 when it never observed the workspace. */
export function getPersistedWorkspaceCleanupActivityAt(workspace: {
  createdAt?: number
  lastActivityAt: number
  lastTerminalUseAt?: number
}): number {
  const lastActivityAt = Number.isFinite(workspace.lastActivityAt) ? workspace.lastActivityAt : 0
  const createdAt = Number.isFinite(workspace.createdAt) ? (workspace.createdAt ?? 0) : 0
  // Written only by a sidebar-inputs host; absent on every other build.
  const terminalUseAt = Number.isFinite(workspace.lastTerminalUseAt)
    ? (workspace.lastTerminalUseAt ?? 0)
    : 0
  return Math.max(lastActivityAt, createdAt, terminalUseAt)
}

export function isWorkspaceOldForCleanup(
  workspace: WorkspaceCleanupInactivityInput,
  scannedAt: number
): boolean {
  return getWorkspaceCleanupInactivityReasons(workspace, scannedAt).length > 0
}

export function shouldHideWorkspaceCleanupCandidate(
  candidate: Pick<
    WorkspaceCleanupCandidate,
    'worktreeId' | 'fingerprint' | 'connectionId' | 'executionHostId'
  >,
  dismissal: WorkspaceCleanupDismissal | undefined
): boolean {
  return (
    dismissal?.worktreeId === candidate.worktreeId &&
    dismissal.fingerprint === candidate.fingerprint &&
    dismissal.classifierVersion === WORKSPACE_CLEANUP_CLASSIFIER_VERSION &&
    // A host-qualified dismissal hides only its own host's row; a legacy one
    // (no host recorded) keeps hiding every row that matches the fingerprint.
    (dismissal.executionHostId === undefined ||
      dismissal.executionHostId === getWorkspaceCleanupCandidateHostId(candidate))
  )
}
