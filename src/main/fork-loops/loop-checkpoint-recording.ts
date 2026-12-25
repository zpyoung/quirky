import { workspaceRestoreFence } from '../native-chat/checkpoints/workspace-restore-fence'
import { LoopArtifactStore } from './loop-artifact-store'
import { LoopCheckpointChoiceStore } from './loop-checkpoint-choice-store'
import type { LoopCheckpointRecording } from './loop-checkpoint-recorder'
import { LoopCheckpointStore } from './loop-checkpoint-store'
import { LoopCheckpoints } from './loop-checkpoints'
import type { LoopDatabase } from './loop-database'
import { LoopRaceStore } from './loop-race-store'
import { LoopRestores, type LoopRestoresDeps } from './loop-restores'
import type { LoopWorkspaceWriters } from './loop-workspace-writers'

/** Puts together what this host needs to keep a loop's checkpoints and to restore one. */
export function createLoopCheckpointRecording(
  args: Omit<
    LoopRestoresDeps,
    'store' | 'choices' | 'artifacts' | 'races' | 'fence' | 'writers' | 'now'
  > & {
    database: LoopDatabase
    artifactRoot: () => string
    writers: LoopWorkspaceWriters
    now?: () => number
  }
): LoopCheckpointRecording & {
  store: LoopCheckpointStore
  artifacts: LoopArtifactStore
  races: LoopRaceStore
} {
  const now = args.now ?? Date.now
  const store = new LoopCheckpointStore(args.database, now)
  const artifacts = new LoopArtifactStore(args.artifactRoot)
  const choices = new LoopCheckpointChoiceStore(args.database, now)
  const races = new LoopRaceStore(args.database, now)
  const deps = { ...args, store, choices, artifacts, races, fence: workspaceRestoreFence, now }
  const checkpoints = new LoopCheckpoints(deps)
  const restores = new LoopRestores(deps, checkpoints)
  return { store, checkpoints, restores, writers: args.writers, artifacts, races }
}
