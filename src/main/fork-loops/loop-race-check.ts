import {
  DEFAULT_CONFIRM_READINGS,
  raceMetrics,
  type AdaptiveLoopConfig
} from '../../shared/fork-loops/adaptive-objective'
import type { LoopObservation } from '../../shared/fork-loops/adaptive-observation'
import type { RaceMeasurement } from '../../shared/fork-loops/loop-race'
import type { LoopCallMeter } from './loop-call-meter'
import { readTreeFile } from './loop-checkpoint-tree'
import type { StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { raceScope, type RaceContents, type RaceStart } from './loop-race-records'
import { observeSignals } from './loop-signal-observer'
import { savedFilesInput } from './loop-workspace-input'

type CheckTools = Pick<
  LoopEvidenceTools,
  'runCheck' | 'evaluate' | 'assessRubric' | 'compareVersions' | 'snapshotTree' | 'diffTrees'
>

/** What each round of a check measures: everything once, then the readings a number still needs. */
function roundsOf(adaptive: AdaptiveLoopConfig): string[][] {
  const metrics = raceMetrics(adaptive.objective)
  const needed = metrics.map(({ id, confirmReadings = DEFAULT_CONFIRM_READINGS }) => ({
    id,
    readings: confirmReadings
  }))
  const constraints = (adaptive.constraints ?? []).map(({ id }) => id)
  const rounds = Math.max(1, ...needed.map(({ readings }) => readings))
  return Array.from({ length: rounds }, (_, round) => [
    ...needed.filter(({ readings }) => readings > round).map(({ id }) => id),
    ...(round === 0 ? constraints : [])
  ])
}

/** Whether the check itself changed a file git keeps, so its numbers are about no saved state. */
async function changedSavedFiles(
  contents: RaceContents,
  { workspace }: LoopTargets,
  tools: CheckTools
): Promise<boolean> {
  const after = await tools.snapshotTree(workspace)
  const stats =
    after && (await tools.diffTrees({ treeId: contents.tree, headSha: null }, after, workspace))
  if (!stats) {
    return true
  }
  for (const path of stats.files) {
    if ((await readTreeFile(workspace.workspacePath, contents.tree, path)).kind !== 'missing') {
      return true
    }
  }
  return false
}

/**
 * Measures the whole goal in a worktree that holds `contents` and nothing else. Null when `signal`
 * aborted, because half a measurement is none.
 */
export async function measureRaceContents(args: {
  loop: StoredLoop
  raceId: string
  start: Pick<RaceStart, 'adaptive' | 'objective' | 'environment'>
  contents: RaceContents
  targets: LoopTargets
  tools: CheckTools
  meter?: LoopCallMeter
  signal: AbortSignal
  now(): number
}): Promise<RaceMeasurement | null> {
  const { loop, start, contents, targets, tools, signal, now } = args
  const startedAt = now()
  const input = savedFilesInput(contents)
  const observations: LoopObservation[] = []
  for (const [index, signalIds] of roundsOf(start.adaptive).entries()) {
    const observed = await observeSignals({
      loop,
      adaptive: start.adaptive,
      signalIds,
      scope: raceScope(args.raceId),
      objectiveRevision: start.objective.revision,
      iteration: null,
      lastAssistantMessage: undefined,
      isAsLeftBy: async () => false,
      input,
      environment: start.environment,
      targets,
      tools,
      ...(args.meter ? { meter: args.meter } : {}),
      signal,
      now
    })
    if (!observed) {
      return null
    }
    for (const observation of observed) {
      observations.push({ ...observation, seq: observations.length + 1, round: index + 1 })
    }
  }
  const isChanged = await changedSavedFiles(contents, targets, tools)
  return signal.aborted
    ? null
    : {
        observations,
        doubts: isChanged ? ['workspace-unknown'] : [],
        elapsedMs: Math.max(0, Math.round(now() - startedAt))
      }
}
