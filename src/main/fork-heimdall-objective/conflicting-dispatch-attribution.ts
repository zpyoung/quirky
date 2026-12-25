import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import {
  isObjectiveMetadataPath,
  objectiveGitCommandForTarget,
  type ObjectiveWorkspaceTarget
} from './content-identity'

async function commitPaths(
  target: ObjectiveWorkspaceTarget,
  commitSha: string
): Promise<Set<string>> {
  const stdout = (
    await objectiveGitCommandForTarget(target)([
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '--no-renames',
      '-r',
      '-z',
      `${commitSha}^`,
      commitSha
    ])
  ).stdout
  return new Set(
    stdout.split('\0').filter((path) => path.length > 0 && !isObjectiveMetadataPath(path))
  )
}

function gitExitCode(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('code' in error)) {
    return null
  }
  const code = error.code
  return typeof code === 'number'
    ? code
    : typeof code === 'string' && /^\d+$/u.test(code)
      ? Number(code)
      : null
}

export async function commitIsAfterBaseline(
  target: ObjectiveWorkspaceTarget,
  commitSha: string,
  baseCommit: string
): Promise<boolean> {
  try {
    await objectiveGitCommandForTarget(target)([
      'merge-base',
      '--is-ancestor',
      commitSha,
      baseCommit
    ])
    return false
  } catch (error) {
    if (gitExitCode(error) === 1) {
      return true
    }
    throw error
  }
}

/** Applied dispatches the record had not seen that touch one of its conflicting paths. */
export async function conflictingAppliedDispatches(args: {
  target: ObjectiveWorkspaceTarget
  record: ObjectiveDispatchRecord
  dispatches: readonly ObjectiveDispatchRecord[]
  conflictPaths: readonly string[]
}): Promise<ObjectiveDispatchRecord[]> {
  const conflicts = new Set(args.conflictPaths)
  const matches: ObjectiveDispatchRecord[] = []
  for (const candidate of args.dispatches) {
    if (
      candidate.state !== 'applied' ||
      candidate.appliedCommitSha === null ||
      candidate.dispatchId === null ||
      candidate.revisionId !== args.record.revisionId ||
      candidate.taskKey === args.record.taskKey ||
      !(await commitIsAfterBaseline(
        args.target,
        candidate.appliedCommitSha,
        args.record.baseCommit
      ))
    ) {
      continue
    }
    const paths = await commitPaths(args.target, candidate.appliedCommitSha)
    if ([...paths].some((path) => conflicts.has(path))) {
      matches.push(candidate)
    }
  }
  return matches
}
