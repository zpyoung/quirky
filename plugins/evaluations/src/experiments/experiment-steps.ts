import type { Context } from '@quirky/plugin-sdk'
import { openDatasets, type WithProjectDb } from '../dataset/dataset-commands'
import { decisionReason } from '../evidence/evidence-records'
import { sessionFolders } from '../reviews/session-reviewer'
import type { BackgroundStep } from '../section-commands'
import { waitForWork } from '../wait-for-work'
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
import { loadMeasuredBinding } from './measured-approval'
import { advanceMeasured, forgetMeasuredPasses, publishVerdicts } from './measured-step'
import { recordedLauncher } from './recorded-launcher'
import { buildTrialSchedule } from './trial-schedule'

/** One pass at a time for each experiment, whether the panel or the job asks. */
const advancing = new Map<string, Promise<void>>()

/** With the folders where nothing but a person or an erased case deletes them. */
export function storeOpener(
  context: Context,
  projectKey: string,
  withProjectDb: WithProjectDb,
  folders: 'attempt' | 'host' = 'attempt'
): OpenStore {
  return (work) =>
    withProjectDb(projectKey, async (db) => {
      const { path } = await context.profile.directory()
      // Measured trials run in host folders an agent can start in; manual attempts stay in the
      // profile folders a person opens by hand.
      const hostFolders =
        folders === 'host' ? sessionFolders(context, projectKey) : attemptHostFolders(path)
      return work(recordedStore(await openDatasets(context, db, projectKey, { hostFolders })))
    })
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
  const { datasets, records } = store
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
  // A measured binding drives this experiment instead; the two lanes must never race a trial.
  if (loadMeasuredBinding(store, experimentId)) {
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
      await waitForWork(startTests(), Math.max(0, clock.deadline - clock.now()))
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
    onDecided: (verdicts, now) => publishVerdicts(store, run, value, verdicts, now)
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
type AdvanceStep = (
  openStore: OpenStore,
  projectKey: string,
  subject: string,
  clock: StepClock,
  context: Context
) => Promise<void>

export function stepOver(
  kind: string,
  advance: AdvanceStep,
  subject: string,
  folders: 'attempt' | 'host' = 'attempt'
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
      const openStore = storeOpener(context, projectKey, withProjectDb, folders)
      const waiting = await openStore(async ({ records }) =>
        records.openStates(projectKey, kind).map(({ stateId }) => stateId)
      )
      for (const stateId of waiting) {
        if (Date.now() >= deadline) {
          return
        }
        await advance(openStore, projectKey, stateId, { now: Date.now, deadline }, context).catch(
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
const advanceMeasuredExperiments = stepOver(
  RECORDED_EXPERIMENT,
  advanceMeasured,
  'a measured experiment',
  'host'
)

export const experimentSteps: BackgroundStep = {
  async run(...input) {
    await removeHalfMadeFolders(...input)
    await advanceExperiments(...input)
    await advanceMeasuredExperiments(...input)
  },
  reset() {
    advancing.clear()
    forgetTestPasses()
    forgetOpeningFolders()
    forgetMeasuredPasses()
  }
}
