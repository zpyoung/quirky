import type { BehaviorReviewUnavailable } from '../../shared/behavior-review/behavior-review'
import type { ReviewComparison } from '../../shared/rpc-contract/review-behavior-params'
import {
  findGitObjects,
  listChangedTreePaths,
  sourceBaseCommit
} from '../plugins/source-git-objects'

const MAX_KEPT = 64
/** The tree without files, which Git knows by name in every repository. */
const EMPTY_TREES: ReadonlyMap<number, string> = new Map([
  [40, '4b825dc642cb6eb9a060e54bf8d69288fbee4904'],
  [64, '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321']
])

export type PinnedVersion = { commit: string | null; tree: string }
export type ComparedTrees = {
  base: PinnedVersion
  head: PinnedVersion
  /** Files that differ, a renamed one by both of its names. */
  paths: string[]
}
/** A comparison that names two versions. */
export type PinnedComparison = Exclude<ReviewComparison, { mode: 'unpinned' }>
export type ReviewRefs = { base: string; head: string }

async function versionsOf(
  cwd: string,
  comparison: PinnedComparison,
  signal: AbortSignal
): Promise<Omit<ComparedTrees, 'paths'> | BehaviorReviewUnavailable> {
  if (comparison.mode === 'snapshots') {
    const { before, after } = comparison
    const found = await findGitObjects(cwd, [before, after], signal)
    return found.every((object) => object?.type === 'tree')
      ? { base: { commit: null, tree: before }, head: { commit: null, tree: after } }
      : 'versions-gone'
  }
  const { mode, base, head } = comparison
  const [headTree, baseTree] = await findGitObjects(
    cwd,
    [`${head}^{tree}`, ...(base ? [`${base}^{tree}`] : [])],
    signal
  )
  if (!headTree || (base && !baseTree)) {
    return 'not-fetched'
  }
  const version = { commit: head, tree: headTree.oid }
  if (!base || !baseTree) {
    return { base: { commit: null, tree: EMPTY_TREES.get(head.length) ?? '' }, head: version }
  }
  if (mode === 'direct') {
    return { base: { commit: base, tree: baseTree.oid }, head: version }
  }
  const commit = await sourceBaseCommit(cwd, base, head, signal)
  const [tree] = commit ? await findGitObjects(cwd, [`${commit}^{tree}`], signal) : []
  return tree ? { base: { commit, tree: tree.oid }, head: version } : 'no-common-base'
}

/**
 * Resolves what a review compares to two trees, from what the repository already holds. A commit
 * that isn't there is an answer, never a reason to fetch.
 */
export class ComparedTreesReader {
  private readonly kept = new Map<string, ComparedTrees>()

  async read(
    cwd: string,
    comparison: PinnedComparison,
    signal: AbortSignal
  ): Promise<ComparedTrees | BehaviorReviewUnavailable> {
    const key = JSON.stringify([cwd, comparison])
    const known = this.kept.get(key)
    if (known) {
      return known
    }
    const versions = await versionsOf(cwd, comparison, signal)
    if (typeof versions === 'string') {
      return versions
    }
    const { base, head } = versions
    const trees = {
      ...versions,
      paths: await listChangedTreePaths(cwd, base.tree, head.tree, signal)
    }
    // Commits and trees never change, so only what was found is kept.
    this.kept.set(key, trees)
    for (const [oldest] of this.kept) {
      if (this.kept.size <= MAX_KEPT) {
        break
      }
      this.kept.delete(oldest)
    }
    return trees
  }

  /** Whether the refs a comparison was read from stand for other code by now. */
  async moved(
    cwd: string,
    comparison: PinnedComparison,
    refs: ReviewRefs | undefined,
    pinned: ComparedTrees,
    signal: AbortSignal
  ): Promise<boolean> {
    if (!refs || !('head' in comparison)) {
      return false
    }
    // Branches first, as the branch diff reads them, so a tag of the same name isn't taken for one.
    const names = [
      `refs/remotes/${refs.base}`,
      `refs/heads/${refs.base}`,
      refs.base,
      `refs/heads/${refs.head}`,
      refs.head
    ]
    const found = await findGitObjects(
      cwd,
      names.map((name) => `${name}^{commit}`),
      signal
    )
    const base = found.slice(0, 3).find(Boolean)
    const head = found.slice(3).find(Boolean)
    if (!base || !head) {
      return true
    }
    if (base.oid === comparison.base && head.oid === comparison.head) {
      return false
    }
    // A base that only moved on leaves the review as it was.
    const now = await this.read(cwd, { ...comparison, base: base.oid, head: head.oid }, signal)
    return (
      typeof now === 'string' ||
      now.base.tree !== pinned.base.tree ||
      now.head.tree !== pinned.head.tree
    )
  }
}
