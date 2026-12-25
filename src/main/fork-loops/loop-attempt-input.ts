import type { LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import type { LoopRubricArtifact } from '../../shared/fork-loops/loop-rubric'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { StoredIteration } from './loop-database'
import type { IterationContext, LoopEvidenceTools } from './loop-driver-types'
import {
  isLoopFile,
  PROTECTED_PATHS_UNVERIFIED,
  type iterationEvidenceOf
} from './loop-iteration-evidence'
import type { LoopWorkspaceTarget } from './loop-notes-file'

/** What the host knows an attempt was measured against, null where it can't tell. */
export type AttemptOrigin = { identity: string | null; inScope: boolean | null }

export const UNKNOWN_ORIGIN: AttemptOrigin = { identity: null, inScope: null }

function treeInput(treeId: string): string {
  return `tree:${treeId}`
}

/**
 * Names the state that attempts build on. It stays the same while only workers change the files,
 * and becomes the tree an attempt started from once anyone else did. A crash hides who did.
 */
async function identityOf(args: {
  ctx: IterationContext
  iterations: readonly StoredIteration[]
  attempts: readonly LoopAttempt[]
  diffTrees: LoopEvidenceTools['diffTrees']
}): Promise<string | null> {
  const { ctx, iterations, attempts } = args
  const { before, targets } = ctx
  const earlier = iterations.filter(
    ({ n, attempt, promptSent }) =>
      promptSent !== '' && (n < ctx.n || (n === ctx.n && attempt < ctx.attempt))
  )
  const first = earlier.at(0)
  if (!before || !targets) {
    return null
  }
  if (!first) {
    return treeInput(before.treeId)
  }
  const measured = earlier.findLast(({ treeAfter }) => treeAfter !== null)
  const leftAt = measured?.treeAfter ?? first.treeBefore
  const identity = measured
    ? attempts.find(({ n, attempt }) => n === measured.n && attempt === measured.attempt)?.input
        .identity
    : first.treeBefore && treeInput(first.treeBefore)
  if (!leftAt) {
    return null
  }
  if (leftAt !== before.treeId) {
    const diff = await args.diffTrees({ treeId: leftAt, headSha: null }, before, targets.workspace)
    if (!diff) {
      return null
    }
    if (diff.files.some((file) => !isLoopFile(file))) {
      return earlier.at(-1) === measured ? treeInput(before.treeId) : null
    }
  }
  return identity ?? treeInput(before.treeId)
}

/** The files a rubric names, when files are all that decides the objective. */
function judgedPaths({ adaptive }: LoopConfig): string[] {
  if (adaptive?.objective.kind !== 'complete') {
    return []
  }
  const artifacts = adaptive.objective.signals.flatMap(
    ({ probe }): (LoopRubricArtifact | null)[] =>
      probe.kind === 'rubric' ? probe.rubric.artifacts : [null]
  )
  const paths = artifacts.map((artifact) => (artifact && 'path' in artifact ? artifact.path : null))
  return paths.every((path) => path !== null) ? paths : []
}

/** Whether the work stayed inside the paths the owner declared. */
async function scopeOf(
  config: LoopConfig,
  { diff, protectedPathHits, treeAfter }: ReturnType<typeof iterationEvidenceOf>,
  { runGit }: LoopWorkspaceTarget
): Promise<boolean | null> {
  const changed = diff?.files.filter((file) => !isLoopFile(file)) ?? []
  if (changed.length === 0 || protectedPathHits.includes(PROTECTED_PATHS_UNVERIFIED)) {
    return null
  }
  if (protectedPathHits.length > 0) {
    return false
  }
  const judged = judgedPaths(config)
  if (judged.length === 0) {
    return config.protectedPaths?.length ? true : null
  }
  if (changed.some((file) => judged.includes(file))) {
    return true
  }
  // a judged file that git ignores never shows up in a diff, so its absence proves nothing
  const tracked =
    runGit && treeAfter
      ? await runGit(['ls-tree', '--full-tree', '--name-only', treeAfter, '--', ...judged]).catch(
          () => null
        )
      : null
  return tracked && tracked.stdout.trim().split('\n').length === judged.length ? false : null
}

export async function readAttemptOrigin(args: {
  ctx: IterationContext
  config: LoopConfig
  evidence: ReturnType<typeof iterationEvidenceOf>
  iterations: readonly StoredIteration[]
  attempts: readonly LoopAttempt[]
  diffTrees: LoopEvidenceTools['diffTrees']
}): Promise<AttemptOrigin> {
  const { ctx, config, evidence } = args
  return {
    identity: await identityOf(args),
    inScope: ctx.targets ? await scopeOf(config, evidence, ctx.targets.workspace) : null
  }
}
