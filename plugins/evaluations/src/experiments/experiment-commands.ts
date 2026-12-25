import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { answer, isEvaluator, uploads, type WithProjectDb } from '../dataset/dataset-commands'
import { decisionReason, type Actor } from '../evidence/evidence-records'
import { ownerActor } from '../evidence/owner-actor'
import { frontierIdOf } from '../search/frontier-publishing'
import type { StateKey } from '../records/evaluation-records'
import { addSampleExperiment } from '../seeds/recorded-attempts-sample'
import {
  attemptPlan,
  closeFolder,
  folderOf,
  openAttemptFolders,
  openFolderCount,
  openFolders,
  takeResult
} from './attempt-folders'
import {
  attemptStatementSchema,
  loadRecorded,
  recordedKey,
  RECORDED_EXPERIMENT,
  recordedOrdinals,
  saveRecorded,
  type RecordedStore
} from './attempt-recording'
import { addPlan, approvePlan, previewPlan } from './experiment-approval'
import { experimentResults, repairResults } from './experiment-results'
import { EXPERIMENT, openRun } from './experiment-run'
import { cancelExperiment } from './experiment-runner'
import { advanceRecorded, storeOpener } from './experiment-steps'
import { untestedAttempts } from './hidden-test-scorer'
import { parseRecordedPlan, recordedArms } from './recorded-plan'
import { buildTrialSchedule } from './trial-schedule'

const LIST_LIMIT = 50
const TASK_SHOWN = 600
// Panel messages are capped at 64 KiB, and a character can take several bytes.
const TEXT_PART = 12_000
/** The host ends a command after 30 seconds, and one folder can take most of the rest. */
const COMMAND_MS = 12_000

const projectKey = z.string().min(1)
const experimentId = z.string().min(1).max(128)
const workspaceId = z.string().min(1).max(128)

const readInput = z.discriminatedUnion('view', [
  z.strictObject({ projectKey, view: z.literal('list') }),
  z.strictObject({ projectKey, view: z.enum(['experiment', 'folders']), experimentId }),
  z.strictObject({
    projectKey,
    view: z.literal('task'),
    workspaceId,
    offset: z.number().int().nonnegative().default(0)
  })
])
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('add'), uploadId: z.string().min(1).max(64) }),
  z.strictObject({ projectKey, action: z.literal('add-sample') }),
  z.strictObject({
    projectKey,
    action: z.literal('approve'),
    experimentId,
    /** Of the plan that the person was looking at. */
    shownDigest: z.string().max(64)
  }),
  z.strictObject({
    projectKey,
    action: z.enum(['open-folders', 'score-available', 'cancel', 'remove', 'continue']),
    experimentId
  }),
  z.strictObject({
    projectKey,
    action: z.literal('take-results'),
    experimentId,
    results: z.array(attemptStatementSchema.extend({ workspaceId })).min(1).max(10)
  }),
  z.strictObject({ projectKey, action: z.literal('close-folder'), workspaceId })
])
type Action = z.infer<typeof actInput>

function counts({ records, projectKey: project }: RecordedStore) {
  return {
    open: records.openStates(project, RECORDED_EXPERIMENT).length,
    ended: records.closedStates(project, RECORDED_EXPERIMENT).length
  }
}

function describe(store: RecordedStore, wanted: string) {
  const { value, createdAt } = loadRecorded(store, wanted)
  const { file } = value
  const shared = {
    experimentId: wanted,
    name: file.name,
    purpose: file.purpose,
    isSample: value.isSample,
    createdAt
  }
  const plan = attemptPlan(store, wanted)
  if (!plan) {
    const planned = { done: 0, tested: 0, attempts: null, folders: 0, isUnreplayable: false }
    return { ...shared, ...planned, state: value.isSample ? 'finished' : 'planned' }
  }
  const attempts = buildTrialSchedule(plan.run.frozen).length
  const done = recordedOrdinals(store, wanted).size
  const folders = openFolders(store, wanted).length
  const isWaiting = folders > 0 || (done < attempts && !value.scoresWhatIsThere)
  return {
    ...shared,
    attempts,
    done,
    tested: done - untestedAttempts(store, wanted).length,
    folders,
    isUnreplayable:
      store.datasets.experiments.get(plan.approval.datasetExperimentId).unreplayableReason !== null,
    state:
      plan.ledger.phase === 'cancelled'
        ? 'cancelled'
        : !plan.stored.isOpen
          ? 'finished'
          : isWaiting
            ? 'attempts'
            : 'testing'
  }
}

/** A sample never had an approval, so it is read straight from its ledger. */
function resultsOf(store: RecordedStore, wanted: string) {
  const opened = openRun(store.records, {
    projectKey: store.projectKey,
    kind: EXPERIMENT,
    stateId: wanted
  })
  const results = opened && experimentResults(opened.run, opened.stored)
  return (
    results && {
      ...results,
      repairs: repairResults(store, wanted, opened.run, opened.stored),
      frontierId: frontierIdOf(store.records, store.projectKey, opened.run.frozen.plan)
    }
  )
}

async function readExperiment(store: RecordedStore, wanted: string) {
  const { value } = loadRecorded(store, wanted)
  const experiment = describe(store, wanted)
  const approval = value.approval && { by: value.approval.by.id, at: value.approval.at }
  const all = openFolderCount(store)
  return {
    experiment,
    plan: value.file,
    approval,
    preview:
      experiment.state === 'planned'
        ? await answer(async () => previewPlan(store, value, Date.now()))
        : null,
    results: resultsOf(store, wanted),
    scoresWhatIsThere: value.scoresWhatIsThere,
    foldersElsewhere: all - experiment.folders
  }
}

/** What someone needs to do the work, and nothing that says what the case is about. */
function taskOf(store: RecordedStore, wanted: string): string {
  const { experimentId: owner, taskId } = folderOf(store, wanted)
  const { approval } = loadRecorded(store, owner).value
  const inputs = store.datasets.experiments
    .evaluatorTasks(approval?.datasetExperimentId ?? '')
    .find((item) => item.taskId === taskId)?.body?.participant
  if (!inputs) {
    throw new DatasetProblem('case_withdrawn')
  }
  const { requirements, environment } = inputs
  const runtime =
    environment.runtime === 'node' && environment.minimumMajor
      ? `Node.js ${environment.minimumMajor}+`
      : null
  return [requirements, runtime, environment.notes].filter((part) => part !== null).join('\n\n')
}

function readFolders(store: RecordedStore, wanted: string) {
  const { value } = loadRecorded(store, wanted)
  const plan = attemptPlan(store, wanted)
  const schedule = plan ? buildTrialSchedule(plan.run.frozen) : []
  return {
    experiment: describe(store, wanted),
    arms: recordedArms(value.file).map(({ id, name, setup }) => ({ id, name, setup })),
    asksForRepairs: value.file.baseline.strategy !== null,
    environment: value.file.environment,
    providers: value.file.providers,
    // A crash left the others half made, and the next pass deletes them with whatever is in them.
    folders: openFolders(store, wanted)
      .filter(({ phase }) => phase === 'open')
      .map((folder) => {
        const task = taskOf(store, folder.workspaceId)
        return {
          workspaceId: folder.workspaceId,
          path: folder.path,
          phase: folder.phase,
          arm: folder.arm,
          number: schedule.findIndex(({ operationId }) => operationId === folder.operationId) + 1,
          task: task.slice(0, TASK_SHOWN),
          isWholeTask: task.length <= TASK_SHOWN
        }
      })
      .sort((left, right) => left.number - right.number)
  }
}

export async function readExperiments(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
): Promise<object> {
  const input = readInput.parse(rawInput)
  const openStore = storeOpener(context, input.projectKey, withProjectDb)
  return answer(() =>
    openStore(async (store): Promise<object> => {
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        // A paired device gets counts only: a plan or a task can say what a case is about.
        return { counts: { ...counts(store), folders: openFolderCount(store) } }
      }
      switch (input.view) {
        case 'list': {
          const { records } = store
          const holding = new Set(openFolders(store).map(({ experimentId: owner }) => owner))
          // Only its own page closes a folder, so an experiment that has one is never cut off.
          const rank = ({ stateId }: StateKey): number => (holding.has(stateId) ? 0 : 1)
          const all = [
            ...records.openStates(input.projectKey, RECORDED_EXPERIMENT).toReversed(),
            ...records.closedStates(input.projectKey, RECORDED_EXPERIMENT)
          ].toSorted((left, right) => rank(left) - rank(right))
          return {
            counts: counts(store),
            folders: openFolderCount(store),
            experiments: all.slice(0, LIST_LIMIT).map(({ stateId }) => describe(store, stateId))
          }
        }
        case 'experiment':
          return readExperiment(store, input.experimentId)
        case 'folders':
          return readFolders(store, input.experimentId)
        case 'task': {
          const text = taskOf(store, input.workspaceId)
          const end = input.offset + TEXT_PART
          return {
            text: text.slice(input.offset, end),
            nextOffset: end < text.length ? end : null
          }
        }
      }
    })
  )
}

function scoreAvailable(store: RecordedStore, wanted: string): void {
  store.records.transaction(() => {
    const plan = attemptPlan(store, wanted)
    if (!plan || plan.ledger.phase !== 'running') {
      throw new DatasetProblem('experiment_ended')
    }
    if (recordedOrdinals(store, wanted).size === 0) {
      throw new DatasetProblem('nothing_to_score')
    }
    const { value, revision } = loadRecorded(store, wanted)
    saveRecorded(store, wanted, revision, { ...value, scoresWhatIsThere: true })
  })
}

/** Another window may have approved it since this one showed it, and then only `cancel` may end it. */
function removePlan(store: RecordedStore, wanted: string): void {
  store.records.transaction(() => {
    if (loadRecorded(store, wanted).value.approval !== null) {
      throw new DatasetProblem('plan_changed')
    }
    store.records.removeState(recordedKey(store, wanted))
  })
}

/** Folders stay, because they can hold work. */
function cancel(store: RecordedStore, wanted: string): void {
  store.records.transaction(() => {
    const outcome = cancelExperiment(
      store.records,
      { projectKey: store.projectKey, kind: EXPERIMENT, stateId: wanted },
      decisionReason('experiment_cancelled', wanted),
      Date.now()
    )
    if (!outcome.ok) {
      throw new DatasetProblem('experiment_ended')
    }
  })
}

/** One refusal doesn't keep the others from being saved. */
async function takeResults(
  store: RecordedStore,
  { experimentId: wanted, results }: Extract<Action, { action: 'take-results' }>,
  by: Actor
) {
  const refused: { workspaceId: string; problem: string; detail: string | null }[] = []
  for (const { workspaceId: folder, ...statement } of results) {
    const taken = await answer(async () => {
      await takeResult(store, folder, statement, by)
      return {}
    })
    if ('problem' in taken) {
      refused.push({ workspaceId: folder, ...taken })
    }
  }
  return { experimentId: wanted, taken: results.length - refused.length, refused }
}

export async function changeExperiments(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
): Promise<object> {
  const input = actInput.parse(rawInput)
  const by = ownerActor(context)
  const { projectKey: project } = input
  const openStore = storeOpener(context, project, withProjectDb)
  const deadline = Date.now() + COMMAND_MS
  return answer(async (): Promise<object> => {
    if (input.action === 'continue') {
      await advanceRecorded(openStore, project, input.experimentId, { now: Date.now, deadline })
      return { experimentId: input.experimentId }
    }
    return openStore(async (store): Promise<object> => {
      switch (input.action) {
        case 'add': {
          const file = uploads.take(`${project}/${input.uploadId}`, 'invalid_experiment')
          const parsed = parseRecordedPlan(file)
          if (!parsed.ok) {
            return { reasons: parsed.reasons }
          }
          const operationId = `recorded-${randomUUID()}`
          const added = addPlan(store, { operationId, file: parsed.plan, by }, Date.now())
          return { experimentId: added }
        }
        case 'add-sample':
          return { experimentId: addSampleExperiment(store, by, Date.now()) }
        case 'approve':
          approvePlan(store, input.experimentId, { shownDigest: input.shownDigest, by }, Date.now())
          return { experimentId: input.experimentId }
        case 'open-folders':
          return {
            experimentId: input.experimentId,
            opened: await openAttemptFolders(store, input.experimentId, deadline)
          }
        case 'take-results':
          return takeResults(store, input, by)
        case 'close-folder':
          await closeFolder(store, input.workspaceId)
          return { experimentId: folderOf(store, input.workspaceId).experimentId }
        case 'score-available':
          scoreAvailable(store, input.experimentId)
          return { experimentId: input.experimentId }
        case 'cancel':
          cancel(store, input.experimentId)
          return { experimentId: input.experimentId }
        case 'remove':
          removePlan(store, input.experimentId)
          return { experimentId: null }
        default:
          throw new Error('unknown_action')
      }
    })
  })
}
