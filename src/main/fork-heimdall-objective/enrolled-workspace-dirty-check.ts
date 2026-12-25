import type { ExecuteContext } from '../../shared/fork-heimdall/kind-contract'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import { objectiveGitCommandForTarget } from './content-identity'
import type { ObjectiveSnapshotBinding } from './execution-context'
import { objectiveDirtyPathsByTerritory } from './landing-territory'
import { OBJECTIVE_MERGE_TRAIN_MAX_PATHS } from './merge-train-git'
import type { ObjectiveStore } from './objective-store'

export const TRAIN_PAUSED_NOTE_PREFIX = 'Merge train paused by operator edits:'
const TRAIN_NOTE_MAX_CHARS = 2_048

export class ObjectiveEnrolledWorkspaceDirtyError extends Error {
  readonly result: {
    kind: 'paused-dirty'
    paths: string[]
    pathCount: number
    pathsTruncated: boolean
  }

  constructor(paths: readonly string[]) {
    super('objective-train-paused')
    this.name = 'ObjectiveEnrolledWorkspaceDirtyError'
    this.result = {
      kind: 'paused-dirty',
      paths: paths.slice(0, OBJECTIVE_MERGE_TRAIN_MAX_PATHS),
      pathCount: paths.length,
      pathsTruncated: paths.length > OBJECTIVE_MERGE_TRAIN_MAX_PATHS
    }
  }
}

function pausedDirtyNote(paths: readonly string[]): string {
  const bounded = paths.slice(0, OBJECTIVE_MERGE_TRAIN_MAX_PATHS)
  const suffix = paths.length > bounded.length ? ` and ${paths.length - bounded.length} more` : ''
  const value = `${TRAIN_PAUSED_NOTE_PREFIX} ${bounded.join(', ')}${suffix}`
  return value.length <= TRAIN_NOTE_MAX_CHARS
    ? value
    : `${value.slice(0, TRAIN_NOTE_MAX_CHARS - 1)}…`
}

export async function assertEnrolledWorkspaceCleanForParallelDispatch(args: {
  binding: ObjectiveSnapshotBinding
  context: ExecuteContext<ObjectiveWorld>
  objectiveStore: ObjectiveStore
}): Promise<void> {
  if (args.binding.target.kind !== 'git') {
    return
  }
  const status = await objectiveGitCommandForTarget(args.binding.target)([
    'status',
    '--porcelain=v2',
    '-z',
    '--untracked-files=all',
    '--'
  ])
  const classified = objectiveDirtyPathsByTerritory(status.stdout, args.binding)
  const paths = [...classified.inside, ...classified.outside]
  await args.context.lease.assertHeld()
  if (paths.length === 0) {
    args.objectiveStore.clearParallelNoteWithPrefix(
      args.binding.enrollment.watcherId,
      TRAIN_PAUSED_NOTE_PREFIX
    )
    return
  }
  args.objectiveStore.setParallelNote(args.binding.enrollment.watcherId, pausedDirtyNote(paths))
  throw new ObjectiveEnrolledWorkspaceDirtyError(paths)
}
