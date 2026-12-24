import { selectWorktreeHasPendingAsk } from '../../fork-ask-question-tool/pending-ask-attention'
import { withoutAvatarHomeFolders } from '../../../../../shared/avatar/avatar-home-paths'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { toNeedsYouEntry, type NeedsYouEntry } from '../../../../../shared/workspace-view/needs-you'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../../../../shared/execution-host'
import { getIndexedAllWorktrees } from '@/store/worktree-repo-index'
import type { AppState } from '@/store/types'
import { selectWorktreeAgentActivitySummary } from '../worktree-agent-activity-summary'
import { getWorkspaceReviewCacheEntries } from '../fork-workspace-review-filters/workspace-review-filter'
import { resolveWorkspaceReview } from '../fork-workspace-review-filters/workspace-review-resolution'

export type NeedsYouSelectorState = Pick<
  AppState,
  | 'worktreesByRepo'
  | 'folderWorkspaces'
  | 'repos'
  | 'tabsByWorktree'
  | 'agentStatusEpoch'
  | 'agentStatusByPaneKey'
  | 'migrationUnsupportedByPtyId'
  | 'retainedAgentsByPaneKey'
  | 'runtimeAgentOrchestrationByPaneKey'
  | 'pendingAsksByPaneKey'
  | 'prCache'
  | 'hostedReviewCache'
> &
  Partial<Pick<AppState, 'needsYouHosts'>>

/** The key a worktree has in the Needs-you set; host-qualified so twins on two hosts stay apart. */
export function needsYouKeyOf(worktree: Pick<Worktree, 'id' | 'hostId'>): string {
  return getWorktreeHostIdentity(worktree)
}

/** Undefined when no review is known, because unknown checks never raise Needs you. */
function checksFailingFor(worktree: Worktree, state: NeedsYouSelectorState): boolean | undefined {
  const repo = state.repos.find((candidate) => candidate.id === worktree.repoId)
  if (!repo) {
    return undefined
  }
  const entries = getWorkspaceReviewCacheEntries(worktree, repo, {
    prCache: state.prCache,
    hostedReviewCache: state.hostedReviewCache
  })
  if (!entries) {
    return undefined
  }
  const { prDisplay, effectiveReviewStaleMerged } = resolveWorkspaceReview(
    worktree,
    entries.hostedReviewEntry,
    entries.prCacheEntry
  )
  if (!prDisplay || effectiveReviewStaleMerged) {
    return undefined
  }
  return prDisplay.status === 'failure'
}

/**
 * Whether the host's Needs you list has this workspace waiting on you, or null when its host keeps
 * no list and the workspace's own signals have to say.
 */
export function ledgerWaitingFor(
  worktree: Pick<Worktree, 'id' | 'hostId'>,
  state: Pick<NeedsYouSelectorState, 'needsYouHosts'>
): boolean | null {
  const parsed = parseExecutionHostId(worktree.hostId)
  const hostKey =
    worktree.hostId === undefined || parsed?.kind === 'local'
      ? LOCAL_EXECUTION_HOST_ID
      : parsed?.kind === 'runtime'
        ? parsed.id
        : null
  const host = hostKey === null ? undefined : state.needsYouHosts?.[hostKey]
  return host?.mode === 'ledger' ? host.waitingWorktreeIds.has(worktree.id) : null
}

function entryFor(worktree: Worktree, state: NeedsYouSelectorState): NeedsYouEntry | null {
  const summary = selectWorktreeAgentActivitySummary(state, worktree.id)
  const ledgerWaiting = ledgerWaitingFor(worktree, state)
  return toNeedsYouEntry({
    smartTier: ledgerWaiting === null ? worktree.smartTier : undefined,
    hasPermissionRequest: ledgerWaiting === null ? summary.hasPermission : false,
    hasPendingAsk:
      ledgerWaiting === null ? selectWorktreeHasPendingAsk(state, worktree.id) : ledgerWaiting,
    isUnread: worktree.isUnread,
    unreadSource: worktree.unreadSource,
    checksFailing: checksFailingFor(worktree, state),
    errored: summary.hasFailed
  })
}

const NO_NEEDS_YOU: ReadonlyMap<string, NeedsYouEntry> = new Map()

type NeedsYouCache = {
  inputs: readonly unknown[]
  set: ReadonlyMap<string, NeedsYouEntry>
}
let cache: NeedsYouCache | null = null

function cacheInputs(state: NeedsYouSelectorState): readonly unknown[] {
  return [
    state.worktreesByRepo,
    state.folderWorkspaces,
    state.repos,
    state.tabsByWorktree,
    state.agentStatusEpoch,
    state.migrationUnsupportedByPtyId,
    state.retainedAgentsByPaneKey,
    state.runtimeAgentOrchestrationByPaneKey,
    state.pendingAsksByPaneKey,
    state.needsYouHosts,
    state.prCache,
    state.hostedReviewCache
  ]
}

/**
 * Every worktree that needs the user, with why. One set feeds the Needs you tab and its count, the
 * tinted folded counts and the toggle badge, so they cannot disagree. Computed from signals the
 * store already holds; it fetches nothing. Memoized per store snapshot.
 */
export function selectNeedsYouSet(
  state: NeedsYouSelectorState
): ReadonlyMap<string, NeedsYouEntry> {
  const inputs = cacheInputs(state)
  if (cache && cache.inputs.every((input, index) => Object.is(input, inputs[index]))) {
    return cache.set
  }
  const members = new Map<string, NeedsYouEntry>()
  const rows = [
    ...getIndexedAllWorktrees(state.worktreesByRepo),
    ...withoutAvatarHomeFolders(state.folderWorkspaces ?? []).map(folderWorkspaceToWorktree)
  ]
  for (const worktree of rows) {
    if (worktree.isArchived) {
      continue
    }
    const entry = entryFor(worktree, state)
    if (entry) {
      members.set(needsYouKeyOf(worktree), entry)
    }
  }
  const set = members.size > 0 ? members : NO_NEEDS_YOU
  cache = { inputs, set }
  return set
}

export type NeedsYouSummary = { count: number; erroredCount: number }

/**
 * The "Needs you" number: only workspaces waiting on the user, so it agrees with the titlebar's
 * count. Unread and failing-check rows stay in the list with their badges but are not counted.
 */
export function summarizeNeedsYou(set: ReadonlyMap<string, NeedsYouEntry>): NeedsYouSummary {
  let count = 0
  let erroredCount = 0
  for (const entry of set.values()) {
    if (!entry.reasons.includes('waiting')) {
      continue
    }
    count += 1
    if (entry.errored) {
      erroredCount += 1
    }
  }
  return { count, erroredCount }
}
