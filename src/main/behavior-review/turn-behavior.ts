import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { posix, relative } from 'node:path'
import type { AgentJournalTurnChangesItem } from '../../shared/agent-session-journal-v1-items'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session-record'
import type {
  BehaviorReviewState,
  BehaviorReviewUnavailable
} from '../../shared/behavior-review/behavior-review'
import type {
  AgentSessionTurnBehaviorResult,
  TurnTrees
} from '../../shared/rpc-contract/structured-agent-session-turn-behavior'
import { readTurnChangesReview, type TurnChangesReview } from '../../shared/turn-changes-review'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import { approvedCatalog, projectWorkspaceIds } from '../plugins/plugin-project-scopes'
import type { PluginService } from '../plugins/plugin-service'
import {
  BEHAVIOR_ANALYZER,
  type AnalyzerPort,
  type BehaviorReviews,
  type ReviewRequest
} from './behavior-reviews'

export type TurnPluginHost = AnalyzerPort & {
  findValidPlugin: (key: string) => { projectScopes?: string[] } | null
  options: Pick<PluginService['options'], 'projectCatalog' | 'sourceSnapshots'>
}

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

type Placed = { projectKey: string; workspaceId: string; folder: string | null }

export function turnTreesOf({
  source,
  fromTree,
  toTree
}: AgentJournalTurnChangesItem): TurnTrees | null {
  return source === 'git-tree' && fromTree && toTree ? { fromTree, toTree } : null
}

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
    ...(review && review.reverted.length > 0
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
  plugins: TurnPluginHost
): Promise<Placed | BehaviorReviewUnavailable> {
  const { projectCatalog, sourceSnapshots } = plugins.options
  const scopes = plugins.findValidPlugin(BEHAVIOR_ANALYZER)?.projectScopes
  if (!scopes || !projectCatalog || !sourceSnapshots) {
    return 'not-enabled'
  }
  const location = source.location()
  if (!location) {
    return 'failed'
  }
  const { workspaceId: id } = location
  const names = /^(?:folder|worktree):/.test(id) ? [id] : [`worktree:${id}`, `folder:${id}`]
  const catalog = approvedCatalog(await projectCatalog(), scopes)
  const [found] = scopes.flatMap((projectKey) =>
    projectWorkspaceIds(catalog, projectKey)
      .filter((workspaceId) => names.includes(workspaceId))
      .map((workspaceId) => ({ projectKey, workspaceId }))
  )
  if (!found) {
    return 'not-granted'
  }
  const workspace = await sourceSnapshots.resolveWorkspace(found.workspaceId)
  const launched = await source.directory()
  if (!workspace || workspace.remote || launched === null) {
    return workspace?.remote ? 'remote' : 'failed'
  }
  const folder = await Promise.all([realpath(workspace.path), realpath(launched)]).then(
    ([root, inside]) => relative(root, inside),
    () => null
  )
  if (folder === null || folder.startsWith('..')) {
    return 'failed'
  }
  return { ...found, folder: folder || null }
}

function requestFor(
  sessionId: string,
  body: AgentJournalTurnChangesItem,
  writtenAt: number,
  { projectKey, workspaceId, folder }: Placed,
  plugins: TurnPluginHost
): ReviewRequest | null {
  const pair = turnTreesOf(body)
  const pins = plugins.options.sourceSnapshots?.pinnedTrees
  if (pair && !pins) {
    return null
  }
  const pinned = (tree: string) => () => pins?.pin({ projectKey, workspaceId, tree }) ?? ''
  const paths = body.files
    .flatMap(({ path, oldPath }) => (oldPath ? [path, oldPath] : [path]))
    .filter((path) => !path.startsWith('/') && !path.split('/').includes('..'))
    .map((path) => posix.join(folder ?? '', path))
  const versions = pair ?? { sessionId, turnId: body.turnId, writtenAt, paths }
  return {
    // Two turns or sessions that look at the same trees share one comparison.
    key: createHash('sha256')
      .update(JSON.stringify([projectKey, workspaceId, folder, versions]))
      .digest('hex'),
    projectKey,
    comparison: {
      workspaceId,
      versions: pair
        ? {
            basis: 'pinned-trees',
            pins: { before: pinned(pair.fromTree), after: pinned(pair.toTree) }
          }
        : { basis: 'folder-captures', changedUntil: writtenAt },
      paths,
      folder
    }
  }
}

function samePair(left: TurnTrees | null, right: TurnTrees | null): boolean {
  return left?.fromTree === right?.fromTree && left?.toTree === right?.toTree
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
    plugins: TurnPluginHost | null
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
    start: start && samePair(pair, shown),
    retry
  })
  return answer(withTurnNotes(state, turnNotes(review, pair !== null)))
}
