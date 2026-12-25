import type { RestoreFile } from '../../shared/fork-loops/loop-checkpoint'
import type { WorkspaceState, WorkspaceStep } from './loop-checkpoint-store'
import { unrecordedReason } from './loop-output-files'

export type ChangeOwner = { owner: RestoreFile['owner']; reason: string | null }

/** Files that differ between two trees, or null when git could not say. */
export type TreeDiff = (before: string, after: string) => Promise<string[] | null>

type Changed = {
  paths: ReadonlySet<string>
  /** Whether a path that is not in `paths` is known to be the same. */
  covers: (path: string) => boolean
}

async function changedBetween(
  a: WorkspaceState,
  b: WorkspaceState,
  diff: TreeDiff
): Promise<Changed> {
  const inTree = a.tree && b.tree ? await diff(a.tree, b.tree) : null
  const paths = new Set(inTree)
  const { outputs: before } = a
  const { outputs: after } = b
  const comparable =
    before !== null && after !== null && before.roots.join('\n') === after.roots.join('\n')
  if (comparable) {
    const hashes = new Map(before.files.map((file) => [file.path, file.sha256]))
    for (const file of after.files) {
      if (hashes.get(file.path) !== file.sha256) {
        paths.add(file.path)
      }
      hashes.delete(file.path)
    }
    for (const path of hashes.keys()) {
      paths.add(path)
    }
  }
  const isOutput = (path: string): boolean =>
    (before?.roots ?? after?.roots ?? []).some(
      (root) => path === root || path.startsWith(`${root}/`)
    )
  return {
    paths,
    covers: (path) =>
      isOutput(path)
        ? comparable &&
          unrecordedReason(before, path) === null &&
          unrecordedReason(after, path) === null
        : inTree !== null
  }
}

/**
 * Says who changed each of `paths` between `from` and `now`. A change is the loop's only when every
 * bit of it happened inside a finished step of the loop with nobody else at work; a stretch that was
 * an unfinished iteration left open belongs to nobody known.
 */
export async function classifyChanges(args: {
  from: WorkspaceState
  steps: readonly WorkspaceStep[]
  now: WorkspaceState
  paths: readonly string[]
  diff: TreeDiff
}): Promise<Map<string, ChangeOwner>> {
  const outside: Changed[] = []
  const unfinished: Changed[] = []
  const inside: { step: WorkspaceStep; changed: Changed }[] = []
  let cursor = args.from
  let running = false
  const reach = async (next: WorkspaceState): Promise<void> => {
    const changed = await changedBetween(cursor, next, args.diff)
    ;(running ? unfinished : outside).push(changed)
  }
  for (const step of args.steps) {
    await reach(step.before)
    running = step.after === null
    if (step.after) {
      inside.push({ step, changed: await changedBetween(step.before, step.after, args.diff) })
    }
    cursor = step.after ?? step.before
  }
  await reach(args.now)

  const ownerOf = (path: string): ChangeOwner => {
    const history = [...outside, ...unfinished, ...inside.map(({ changed }) => changed)]
    if (history.some((changed) => !changed.covers(path))) {
      return { owner: 'unknown', reason: 'part of its history since the checkpoint is missing' }
    }
    if (unfinished.some((changed) => changed.paths.has(path))) {
      return { owner: 'unknown', reason: 'it changed around an iteration whose end is not known' }
    }
    const touched = inside.filter(({ changed }) => changed.paths.has(path)).map(({ step }) => step)
    const steps = touched.filter(({ only }) => only === null || only.includes(path))
    const others = [...new Set(steps.flatMap((step) => step.others))]
    if (steps.some((step) => step.saved.includes(path))) {
      return { owner: 'mixed', reason: 'it was saved from an editor while the loop worked' }
    }
    if (others.length > 0) {
      return { owner: 'unknown', reason: `also at work then: ${others.join(', ')}` }
    }
    if (steps.length === touched.length && !outside.some((changed) => changed.paths.has(path))) {
      return { owner: 'loop', reason: null }
    }
    return steps.length === 0
      ? { owner: 'other', reason: 'no finished step of the loop changed it' }
      : { owner: 'mixed', reason: 'it was also changed outside the loop' }
  }
  return new Map(args.paths.map((path) => [path, ownerOf(path)]))
}
