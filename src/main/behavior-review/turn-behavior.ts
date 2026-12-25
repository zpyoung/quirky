import { realpath } from 'node:fs/promises'
import { posix, relative } from 'node:path'
import type { AgentJournalTurnChangesItem } from '../../shared/agent-session-journal-v1-items'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session-record'
import type {
  BehaviorReviewState,
  BehaviorReviewUnavailable
} from '../../shared/behavior-review/behavior-review'
import { withRequirementText } from '../../shared/behavior-review/requirement-text'
import { sameTurnTrees, turnTreesOf } from '../../shared/behavior-review/turn-behavior-answer'
import type {
  AgentSessionTurnBehaviorResult,
  TurnTrees
} from '../../shared/rpc-contract/structured-agent-session-turn-behavior'
import {
  hasRevertedChanges,
  readTurnChangesReview,
  type TurnChangesReview
} from '../../shared/turn-changes-review'
import type { PinnedSourceTree } from '../plugins/pinned-source-trees'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import { nestedRepository } from '../plugins/source-workspace-listing'
import { analyzedWorkspace, type AnalyzerPluginHost } from './analyzed-workspace'
import type { BehaviorReviews, ReviewRequest } from './behavior-reviews'
import { pinnedTreesRequest, reviewKey } from './pinned-trees-request'

export type TurnChangesSource = {
  sessionId: string
  changes: () => Promise<AgentJournalTurnChangesItem | null>
  /** When the turn's card was written, which is when the turn ended. */
  writtenAt: () => Promise<number | null>
  location: () => AgentSessionExecutionLocation | null
  /** The directory the session's agent runs in on this host; null when it has none. */
  directory: () => Promise<string | null>
  /** Whether a reviewed turn's snapshots aged out, when Git may still hold their objects. */
  expired: () => Promise<boolean>
}

type Placed = Omit<PinnedSourceTree, 'tree'> & { folder: string | null }

function unavailable(reason: BehaviorReviewUnavailable): BehaviorReviewState {
  return { state: 'unavailable', reason }
}

/** What the summary has to add for one turn: who may have made the changes, and what became of them. */
function turnNotes(review: TurnChangesReview | undefined, hasTrees: boolean): string[] {
  const writers = [...new Set(review?.otherWriters.map(({ name }) => name))]
  return [
    'This is what changed in the workspace during the turn. It doesn’t show who made each change.',
    ...(review?.commandRan
      ? [
          hasTrees
            ? 'A command ran in this turn and may have made some of these changes.'
            : 'A command ran in this turn. Files that only it changed aren’t included.'
        ]
      : []),
    ...(writers.length > 0 ? [`Also active during the turn: ${writers.join(', ')}.`] : []),
    ...(review?.viewOnly === 'snapshot-late' || review?.viewOnly === 'agent-started'
      ? ['The first snapshot was taken after the turn began, so earlier changes may be missing.']
      : []),
    ...(review && hasRevertedChanges(review)
      ? ['Some of these changes were reverted after the turn.']
      : [])
  ]
}

function withTurnNotes(state: BehaviorReviewState, notes: readonly string[]): BehaviorReviewState {
  return state.state === 'ready'
    ? { ...state, summary: [state.summary, ...notes].join('\n') }
    : state
}

/** The approved project and workspace a session runs in, and the part of it that is the session's. */
async function placeOf(
  source: TurnChangesSource,
  plugins: AnalyzerPluginHost
): Promise<Placed | BehaviorReviewUnavailable> {
  const workspace = await analyzedWorkspace(source.location(), plugins)
  if (typeof workspace === 'string') {
    return workspace
  }
  const { projectKey, workspaceId, path } = workspace
  const launched = await source.directory()
  const folder =
    launched === null
      ? null
      : await Promise.all([realpath(path), realpath(launched)]).then(
          ([root, inside]) => relative(root, inside),
          () => null
        )
  if (folder === null || folder.startsWith('..')) {
    return 'failed'
  }
  // Git ran in the chat's folder, so its trees are in the closest repository.
  const repository = await nestedRepository(path, folder)
  return { projectKey, workspaceId, folder: folder || null, repository }
}

function requestFor(
  sessionId: string,
  body: AgentJournalTurnChangesItem,
  writtenAt: number,
  place: Placed,
  plugins: AnalyzerPluginHost
): ReviewRequest | null {
  const { projectKey, workspaceId, folder } = place
  const pair = turnTreesOf(body)
  const paths = body.files
    .flatMap(({ path, oldPath }) => (oldPath ? [path, oldPath] : [path]))
    .filter((path) => !path.startsWith('/') && !path.split('/').includes('..'))
    .map((path) => posix.join(folder ?? '', path))
  if (pair) {
    const pins = plugins.options.sourceSnapshots?.pinnedTrees
    return pins ? pinnedTreesRequest(place, pair, paths, pins) : null
  }
  return {
    key: reviewKey([projectKey, workspaceId, folder, sessionId, body.turnId, writtenAt, paths]),
    projectKey,
    comparison: {
      workspaceId,
      versions: { basis: 'folder-captures', changedUntil: writtenAt },
      paths,
      folder
    }
  }
}

/** How one turn's changes behave, for the pair of snapshots its card names now. */
export async function readTurnBehavior(
  source: TurnChangesSource,
  {
    turnId,
    pair: shown,
    start,
    retry
  }: { turnId: string; pair: TurnTrees | null; start: boolean; retry: boolean },
  {
    plugins,
    reviews,
    reader
  }: {
    plugins: AnalyzerPluginHost | null
    reviews: BehaviorReviews
    /** Null for a caller the transport couldn't name, which has no grants. */
    reader: ProviderReader | null
  }
): Promise<AgentSessionTurnBehaviorResult> {
  const body = await source.changes()
  const pair = body && turnTreesOf(body)
  const answer = (behavior: BehaviorReviewState): AgentSessionTurnBehaviorResult => ({
    version: 1,
    turnId,
    pair,
    behavior
  })
  if (!body) {
    return answer(unavailable('versions-gone'))
  }
  if (!plugins || !reader) {
    return answer(unavailable('not-enabled'))
  }
  const placed = await placeOf(source, plugins)
  if (typeof placed === 'string') {
    // Everything a device without a grant could learn from is one answer.
    return answer(unavailable(reader.kind === 'paired-device' ? 'not-enabled' : placed))
  }
  const review = readTurnChangesReview(body.review)
  const gone = pair
    ? review && (review.viewOnly === 'expired' || (await source.expired()))
    : body.source === 'git-tree' || body.files.length === 0 || review?.viewOnly === 'expired'
  if (gone) {
    return answer(unavailable((await reviews.refusal(placed, reader)) ?? 'versions-gone'))
  }
  // An unknown end can't be shown to come before a capture, so nothing counts as one after it.
  const writtenAt = pair ? 0 : ((await source.writtenAt()) ?? Infinity)
  const request = requestFor(source.sessionId, body, writtenAt, placed, plugins)
  if (!request) {
    return answer(unavailable('not-enabled'))
  }
  const state = await reviews.read(request, reader, {
    // An obsolete card must not make the host index a pair that nobody will look at.
    start: start && sameTurnTrees(pair, shown),
    retry
  })
  // Last, so that a client can take exactly these lines off again.
  return answer(withRequirementText(withTurnNotes(state, turnNotes(review, pair !== null))))
}
