import { createHash } from 'node:crypto'
import type { PinnedSourceTree, PinnedSourceTrees } from '../plugins/pinned-source-trees'
import type { ReviewRequest } from './behavior-reviews'

/** Equal keys share one run and one answer, whoever asks and whatever they call the versions. */
export function reviewKey(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** A comparison of exactly these two trees of one of a workspace's repositories. */
export function pinnedTreesRequest(
  {
    projectKey,
    workspaceId,
    folder,
    repository
  }: Omit<PinnedSourceTree, 'tree'> & { folder: string | null },
  { fromTree, toTree }: { fromTree: string; toTree: string },
  paths: readonly string[],
  pins: PinnedSourceTrees
): ReviewRequest {
  const pinned = (tree: string) => () => pins.pin({ projectKey, workspaceId, tree, repository })
  return {
    key: reviewKey([projectKey, workspaceId, folder, fromTree, toTree]),
    projectKey,
    comparison: {
      workspaceId,
      versions: {
        basis: 'pinned-trees',
        pins: { before: pinned(fromTree), after: pinned(toTree) }
      },
      paths,
      folder
    }
  }
}
