import { workspaceRestoreFence } from '../native-chat/checkpoints/workspace-restore-fence'
import { LoopArtifactStore } from './loop-artifact-store'
import type { LoopCheckpointRecording } from './loop-checkpoint-recorder'
import { LoopCheckpointStore } from './loop-checkpoint-store'
import { LoopCheckpoints } from './loop-checkpoints'
import type { LoopDatabase } from './loop-database'
import { LoopRestores, type LoopRestoresDeps } from './loop-restores'
import type { LoopWorkspaceWriters } from './loop-workspace-writers'

/** Puts together what this host needs to keep a loop's checkpoints and to restore one. */
export function createLoopCheckpointRecording(
  args: Omit<LoopRestoresDeps, 'store' | 'artifacts' | 'fence' | 'writers' | 'now'> & {
    database: LoopDatabase
    artifactRoot: () => string
    writers: LoopWorkspaceWriters
    now?: () => number
  }
): LoopCheckpointRecording {
  const now = args.now ?? Date.now
  const store = new LoopCheckpointStore(args.database, now)
  const artifacts = new LoopArtifactStore(args.artifactRoot)
  const deps = { ...args, store, artifacts, fence: workspaceRestoreFence, now }
  const checkpoints = new LoopCheckpoints(deps)
  const restores = new LoopRestores(deps, checkpoints)
  return { store, checkpoints, restores, writers: args.writers }
}
