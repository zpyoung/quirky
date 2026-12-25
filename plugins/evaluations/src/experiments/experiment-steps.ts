import type { Context } from '@quirky/plugin-sdk'
import { openDatasets, type WithProjectDb } from '../dataset/dataset-commands'
import { decisionReason } from '../evidence/evidence-records'
import { frontierRulesFrom, publishSettled } from '../search/frontier-publishing'
import type { BackgroundStep } from '../section-commands'
import { ATTEMPT_FOLDER } from './attempt-folder-record'
import {
  attemptHostFolders,
  attemptPlan,
  closeFolder,
  forgetOpeningFolders,
  openFolders,
  removeHalfMade,
  removeUnfinished
} from './attempt-folders'
import {
  loadRecorded,
  loadRecording,
  RECORDED_EXPERIMENT,
  recordedOrdinals,
  recordedStore,
  saveRecorded,
  type AttemptRecording,
  type RecordedStore
} from './attempt-recording'
import { changeExperiment, foldOrThrow } from './experiment-run'
import { advanceExperiment, type ExperimentPorts } from './experiment-runner'
import {
  forgetTestPasses,
  HIDDEN_TESTS,
  hiddenTestScorer,
  runHiddenTestsOf,
  untestedAttempts,
  type OpenStore
} from './hidden-test-scorer'
import { recordedLauncher } from './recorded-launcher'
import { buildTrialSchedule } from './trial-schedule'

/** One pass at a time for each experiment, whether the panel or the job asks. */
const advancing = new Map<string, Promise<void>>()

/** With the folders where nothing but a person or an erased case deletes them. */
export function storeOpener(
  context: Context,
  projectKey: string,
  withProjectDb: WithProjectDb
): OpenStore {
  return (work) =>
    withProjectDb(projectKey, async (db) => {
      const { path } = await context.profile.directory()
      const hostFolders = attemptHostFolders(path)
      return work(recordedStore(await openDatasets(context, db, projectKey, { hostFolders })))
    })
}

/** Resolves early when the tests outlast this pass. They go on, and the next pass looks again. */
export async function waitFor(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([work, waited]).finally(() => clearTimeout(timer))
}

export type StepClock = { now(): number; deadline: number }

/**
 * Tests run only when every attempt is in, or the person won't wait for the rest, and nobody works
 * in a folder any more. An attempt that is left out here can't come back.
 */
async function pass(
  store: RecordedStore,
  experimentId: string,
  startTests: () => Promise<void>,
  clock: StepClock
): Promise<void> {
  const { datasets, records, projectKey } = store
  await datasets.workspaces.closeEndedAttempts()
  await removeUnfinished(store, experimentId)
  // A crash could leave it half made, and only an experiment that is still open gets another pass.
  if (openFolders(store, experimentId).some(({ phase }) => phase === 'opening')) {
    return
  }
  const approved = attemptPlan(store, experimentId)
  if (!approved) {
    return
  }
  const { run, ledger, value, stored } = approved
  const close = () =>
    records.transaction(() => {
      const current = loadRecorded(store, experimentId)
      if (current.isOpen) {
        saveRecorded(store, experimentId, current.revision, current.value, false)
      }
    })
  if (!stored.isOpen) {
    close()
    return
  }
  const recorded = recordedOrdinals(store, experimentId)
  const missing = buildTrialSchedule(run.frozen).filter(
    ({ operationId, ordinal }) =>
      !recorded.has(ordinal) && ledger.trials[operationId].state === 'planned'
  )
  if (ledger.phase === 'running') {
    const folders = openFolders(store, experimentId)
    const isAtWork = folders.some(({ path }) => path !== null)
    if (isAtWork || (missing.length > 0 && !value.scoresWhatIsThere)) {
      return
    }
    for (const { workspaceId } of folders) {
      // Its directory is gone already, but the record alone would keep every test waiting.
      await closeFolder(store, workspaceId)
    }
    if (untestedAttempts(store, experimentId).length > 0) {
      await waitFor(startTests(), Math.max(0, clock.deadline - clock.now()))
      if (untestedAttempts(store, experimentId).length > 0) {
        return
      }
    }
    if (missing.length > 0) {
      const now = clock.now()
      changeExperiment(run, now, ({ ledger: before }) => ({
        ledger: missing.reduce(
          (current, { operationId }) =>
            current.trials[operationId].state === 'planned'
              ? foldOrThrow(run.frozen, current, {
                  type: 'cancel',
                  operationId,
                  reason: decisionReason('recording_missing', operationId),
                  now
                })
              : current,
          before
        ),
        result: null
      }))
    }
  }
  let last: { ordinal: number; recording: AttemptRecording | null } | null = null
  const find = (ordinal: number): AttemptRecording | null => {
    if (last?.ordinal !== ordinal) {
      last = { ordinal, recording: loadRecording(store, experimentId, ordinal) }
    }
    return last.recording
  }
  const ports: ExperimentPorts = {
    launcher: recordedLauncher(find),
    scorer: hiddenTestScorer(store, approved, find, startTests),
    evaluator: HIDDEN_TESTS,
    onDecided: (verdicts, now) => {
      const rules = frontierRulesFrom(run.frozen.plan, value.approval?.at ?? now)
      for (const verdict of verdicts) {
        // Without one complete pair it says nothing, and as the newest it would hide older results.
        if (verdict.coverage.completePairs === 0 && verdict.outcome === 'inconclusive') {
          continue
        }
        const published = publishSettled(records, projectKey, verdict, rules, now)
        if (!published.ok) {
          // The verdict stays, because a comparison that can't take it must not undo it.
          const codes = published.reasons.map(({ code }) => code).join(' ')
          console.error('Could not add a verdict to the trade-offs', experimentId, codes)
        }
      }
    }
  }
  if ((await advanceExperiment(records, ports, run.key, clock)) === 'closed') {
    close()
  }
}

/** Saves its place in the ledger, so a crash at any point only makes the next pass look again. */
export function advanceRecorded(
  openStore: OpenStore,
  projectKey: string,
  experimentId: string,
  clock: StepClock
): Promise<void> {
  const key = JSON.stringify([projectKey, experimentId])
  const known = advancing.get(key)
  if (known) {
    return known
  }
  const work = openStore((store) =>
    pass(store, experimentId, () => runHiddenTestsOf(openStore, projectKey, experimentId), clock)
  ).finally(() => {
    if (advancing.get(key) === work) {
      advancing.delete(key)
    }
  })
  advancing.set(key, work)
  return work
}

/** Goes on with every open state of one kind, one after another. */
export function stepOver(
  kind: string,
  advance: typeof advanceRecorded,
  subject: string
): BackgroundStep['run'] {
  return async (context, projects, withProjectDb, deadline) => {
    for (const projectKey of projects) {
      const hasWork = await withProjectDb(
        projectKey,
        ({ db }) =>
          db
            .prepare(
              'SELECT 1 FROM evaluation_states WHERE project_key = ? AND kind = ? AND is_open = 1'
            )
            .get(projectKey, kind) !== undefined
      )
      if (!hasWork) {
        continue
      }
      const openStore = storeOpener(context, projectKey, withProjectDb)
      const waiting = await openStore(async ({ records }) =>
        records.openStates(projectKey, kind).map(({ stateId }) => stateId)
      )
      for (const stateId of waiting) {
        if (Date.now() >= deadline) {
          return
        }
        await advance(openStore, projectKey, stateId, { now: Date.now, deadline }).catch(
          (error: unknown) => {
            // One that can't go on, such as without the key, must not hold up the others.
            console.error(`Could not go on with ${subject}`, stateId, error)
          }
        )
      }
    }
  }
}

/** Also those of an ended owner, because nobody sees them and one holds back every hidden test. */
const removeHalfMadeFolders = stepOver(
  ATTEMPT_FOLDER,
  (openStore, _projectKey, workspaceId) => openStore((store) => removeHalfMade(store, workspaceId)),
  'a folder'
)
const advanceExperiments = stepOver(RECORDED_EXPERIMENT, advanceRecorded, 'an experiment')

export const experimentSteps: BackgroundStep = {
  async run(...input) {
    await removeHalfMadeFolders(...input)
    await advanceExperiments(...input)
  },
  reset() {
    advancing.clear()
    forgetTestPasses()
    forgetOpeningFolders()
  }
}
