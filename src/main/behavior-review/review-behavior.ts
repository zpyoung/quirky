import type {
  BehaviorReviewState,
  BehaviorReviewUnavailable
} from '../../shared/behavior-review/behavior-review'
import { withRequirementText } from '../../shared/behavior-review/requirement-text'
import type { SourceExcerpt } from '../../shared/behavior-review/source-excerpt'
import type {
  GitReviewBehaviorParams,
  GitReviewBehaviorResult,
  GitReviewSourceParams,
  ReviewedVersions
} from '../../shared/rpc-contract/review-behavior-params'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import {
  analyzedWorkspace,
  type AnalyzedWorkspace,
  type AnalyzerPluginHost
} from './analyzed-workspace'
import type { BehaviorReviews } from './behavior-reviews'
import type { ComparedTrees, ComparedTreesReader, PinnedComparison } from './compared-trees'
import { pinnedTreesRequest } from './pinned-trees-request'
import { readTreeSource } from './tree-source'

export type ReviewBehaviorHost = {
  plugins: AnalyzerPluginHost | null
  reviews: BehaviorReviews
  trees: ComparedTreesReader
  /** Null for a caller the transport couldn't name, which has no grants. */
  reader: ProviderReader | null
  signal: AbortSignal
}

type Resolved = {
  workspace: AnalyzedWorkspace
  comparison: PinnedComparison
  trees: ComparedTrees
}

/** The workspace a review is of, or why this reader can't have it. */
async function readableWorkspace(
  member: ReviewedVersions['member'],
  { plugins, reviews, reader }: ReviewBehaviorHost
): Promise<AnalyzedWorkspace | BehaviorReviewUnavailable> {
  if (!plugins || !reader) {
    return 'not-enabled'
  }
  const workspace = await analyzedWorkspace(member, plugins)
  if (typeof workspace === 'string') {
    // Everything a device without a grant could learn from is one answer.
    return reader.kind === 'paired-device' ? 'not-enabled' : workspace
  }
  return (await reviews.refusal(workspace, reader)) ?? workspace
}

/** The two trees a review compares, or why this reader can't have them. */
async function resolved(
  { member, comparison }: ReviewedVersions,
  host: ReviewBehaviorHost
): Promise<Resolved | BehaviorReviewUnavailable> {
  const workspace = await readableWorkspace(member, host)
  if (typeof workspace === 'string') {
    return workspace
  }
  if (workspace.kind === 'folder') {
    return 'no-versions'
  }
  if (comparison.mode === 'unpinned') {
    return 'not-pinned'
  }
  try {
    const found = await host.trees.read(workspace.path, comparison, host.signal)
    return typeof found === 'string' ? found : { workspace, comparison, trees: found }
  } catch {
    // Git's own message can hold a path.
    return 'failed'
  }
}

/** How the code behaves differently between the two versions a branch or a hosted review compares. */
export async function readReviewBehavior(
  { start, retry, refs, ...versions }: GitReviewBehaviorParams,
  host: ReviewBehaviorHost
): Promise<GitReviewBehaviorResult> {
  const found = await resolved(versions, host)
  const pins = host.plugins?.options.sourceSnapshots?.pinnedTrees
  if (typeof found === 'string' || !pins || !host.reader) {
    const reason = typeof found === 'string' ? found : 'not-enabled'
    const behavior: BehaviorReviewState = { state: 'unavailable', reason }
    return { version: 1, pinned: null, moved: false, behavior }
  }
  const { workspace, comparison, trees } = found
  const { projectKey, workspaceId, repoId, path } = workspace
  const { base, head, paths } = trees
  const moved = await host.trees
    .moved(path, comparison, refs, trees, host.signal)
    // Not being able to tell is no reason to vouch for the versions.
    .catch(() => true)
  const request = {
    ...pinnedTreesRequest(
      { projectKey, workspaceId, folder: null },
      { fromTree: base.tree, toTree: head.tree },
      paths,
      pins
    ),
    anyWorkspace: 'repoId' in versions.member
  }
  return {
    version: 1,
    pinned: { provider: versions.provider, repoId, workspaceId, mode: comparison.mode, base, head },
    moved,
    behavior: withRequirementText(await host.reviews.read(request, host.reader, { start, retry }))
  }
}

/** Lines of one file as one of the two compared versions holds it. */
export async function readReviewSource(
  { side, path, line, endLine, ...versions }: GitReviewSourceParams,
  host: ReviewBehaviorHost
): Promise<SourceExcerpt> {
  const found = await resolved(versions, host)
  if (typeof found === 'string') {
    return { ok: false }
  }
  const { base, head } = found.trees
  const excerpt = await readTreeSource(
    found.workspace.path,
    (side === 'before' ? base : head).tree,
    { path, line, endLine },
    host.signal
  )
  // The owner can take the project or the device away while Git reads.
  const allowed = typeof (await readableWorkspace(versions.member, host)) !== 'string'
  return allowed ? excerpt : { ok: false }
}
