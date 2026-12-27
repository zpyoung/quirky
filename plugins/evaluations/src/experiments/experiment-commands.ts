import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { answer, isEvaluator, uploads, type WithProjectDb } from '../dataset/dataset-commands'
import { COST_UNIT, decisionReason } from '../evidence/evidence-records'
import { ownerActor } from '../evidence/owner-actor'
import { shortlistFreezeDigest } from '../evidence/search-objective'
import { frontierIdOf } from '../search/frontier-publishing'
import { searchStateSchema } from '../search/search-state'
import { finalOneTimeTotal } from '../search/search-spend'
import type { FrozenPlan } from './experiment-plan'
import type { StateKey } from '../records/evaluation-records'
import { addSampleExperiment } from '../seeds/recorded-attempts-sample'
import {
  attemptPlan,
  closeFolder,
  folderOf,
  openAttemptFolders,
  openFolderCount,
  openFolders,
  plannedWork,
  spentWithoutResult
} from './attempt-folders'
import {
  attemptResultsSchema,
  shownFolders,
  takeResults,
  taskText,
  textPart
} from './attempt-folder-pages'
import {
  loadRecorded,
  recordedKey,
  RECORDED_EXPERIMENT,
  recordedOrdinals,
  saveRecorded,
  type RecordedStore
} from './attempt-recording'
import { addPlan, approvePlan, previewPlan } from './experiment-approval'
import { experimentResults, repairResults, storedVerdicts } from './experiment-results'
import { EXPERIMENT, openRun } from './experiment-run'
import { cancelExperiment } from './experiment-runner'
import { advanceRecorded, storeOpener } from './experiment-steps'
import { loadMeasuredBinding } from './measured-approval'
import { approveMeasuredRun, disableMeasuredRun } from './measured-step'
import { untestedAttempts } from './hidden-test-scorer'
import { matchedRecoveryReport, type MatchedRecoveryReport } from './matched-recovery-report'
import { parseRecordedPlan, recordedArms } from './recorded-plan'
import { paybackEntriesOf, rankPayback } from './payback'
import { StoredLoops } from '../loops/loop-store'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { RunObservations } from '../store/run-observations'
import {
  deliveryJoinOf,
  deliverySnapshotOf,
  revisionKey,
  type DeliverySnapshot
} from './payback-delivery'
import { trialEvidence, type TrialLedger } from './trial-ledger'
import { buildTrialSchedule } from './trial-schedule'

const LIST_LIMIT = 50
/** The host ends a command after 30 seconds, and one folder can take most of the rest. */
export const COMMAND_MS = 12_000

const projectKey = z.string().min(1)
const experimentId = z.string().min(1).max(128)
const workspaceId = z.string().min(1).max(128)
/** What a person says was spent in a folder without a result. Null is unknown. */
export const spentInFolder = z.number().int().nonnegative().nullable().default(null)

const readInput = z.discriminatedUnion('view', [
  z.strictObject({
    projectKey,
    view: z.literal('list'),
    /** Editable projection assumptions. They authorize nothing. */
    volume: z.number().int().positive().max(1_000_000).optional(),
    horizonMonths: z.number().int().positive().max(600).optional()
  }),
  z.strictObject({ projectKey, view: z.enum(['experiment', 'folders']), experimentId }),
  z.strictObject({
    projectKey,
    view: z.literal('task'),
    workspaceId,
    offset: z.number().int().nonnegative().default(0)
  }),
  // Seeded offline fixture report (FAB-80): digests, codes and amounts only, computed without
  // a store, a launch or any spend. Evaluator-only, like the experiment detail.
  z.strictObject({ projectKey, view: z.literal('matched-recovery') })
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
    action: z.literal('approve-measured'),
    experimentId,
    agent: z.string().min(1).max(64),
    model: z.string().min(1).max(128).nullable().default(null),
    effort: z.string().min(1).max(64).nullable().default(null)
  }),
  z.strictObject({ projectKey, action: z.literal('disable-measured'), experimentId }),
  z.strictObject({
    projectKey,
    action: z.literal('take-results'),
    experimentId,
    results: attemptResultsSchema
  }),
  z.strictObject({
    projectKey,
    action: z.literal('close-folder'),
    workspaceId,
    spentMicros: spentInFolder
  })
])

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

/**
 * One-time development spend joined by receipt identity: the search spend behind this
 * plan's frozen shortlist plus this plan's own trial and qualification operations,
 * shared charges counted once. Null while any attributable part is unknown, still
 * running, or in another currency; equal totals never fold distinct searches together.
 */
function oneTimeMicrosOf(
  store: RecordedStore,
  frozen: FrozenPlan,
  ledger: TrialLedger
): number | null {
  const { shortlistDigest, limits } = frozen.plan
  if (shortlistDigest === null || `${limits.currency.toLowerCase()}-micros` !== COST_UNIT) {
    return null
  }
  if (ledger.phase === 'running' || ledger.awaitedUsage.length > 0) {
    return null
  }
  const keys = [
    ...store.records.openStates(store.projectKey, 'search'),
    ...store.records.closedStates(store.projectKey, 'search')
  ]
  const matching = keys.flatMap((key) => {
    const parsed = searchStateSchema.safeParse(store.records.state(key)?.state)
    return parsed.success &&
      parsed.data.shortlist !== null &&
      shortlistFreezeDigest(parsed.data.shortlist) === shortlistDigest
      ? [parsed.data]
      : []
  })
  if (
    matching.length === 0 ||
    matching.some(({ phase }) => phase === 'searching' || phase === 'stopping')
  ) {
    return null
  }
  return finalOneTimeTotal(matching, ledger.budget)
}

/** One read's delivery outcomes, under the rule in force. Late corrections land in the next read. */
function deliverySnapshot(store: RecordedStore, now: number): DeliverySnapshot {
  const db = store.datasets.cases.store
  const ledger = new OutcomeLedger(db, store.projectKey)
  const [current] = ledger.rules()
  return deliverySnapshotOf(
    ledger.records(),
    new RunObservations(db).runs(store.projectKey),
    current?.rule ?? null,
    now,
    new StoredLoops(db, store.projectKey).loopsByIssue()
  )
}

/** What each settled candidate would take to earn back, at the stated volume and no more. */
function paybackOf(
  store: RecordedStore,
  wanted: string,
  volume?: number,
  horizonMonths?: number,
  snapshot?: DeliverySnapshot
) {
  const plan = attemptPlan(store, wanted)
  if (!plan) {
    return []
  }
  const verdicts = storedVerdicts(store.records, store.projectKey, plan.run.frozen.digest)
  if (verdicts.length === 0) {
    return []
  }
  const { frozen } = plan.run
  const taken = snapshot ?? deliverySnapshot(store, Date.now())
  const { cohort } = frozen.plan.basis
  return paybackEntriesOf(
    frozen,
    trialEvidence(frozen, plan.ledger),
    verdicts,
    oneTimeMicrosOf(store, frozen, plan.ledger),
    volume,
    horizonMonths,
    (arm) =>
      deliveryJoinOf(taken, {
        projectKey: store.projectKey,
        cohortProjectKey: cohort.projectKey,
        taskClass: cohort.taskClass,
        risk: cohort.risk,
        baselineKey: revisionKey(frozen.plan.baseline.candidate.configuration.definition),
        candidateKey: revisionKey(arm.candidate.configuration.definition),
        currency: frozen.plan.limits.currency
      })
  )
}

/** What measured mode has bound for this experiment, or that the recorded lane drives it. */
function measuredSummary(store: RecordedStore, wanted: string) {
  const binding = loadMeasuredBinding(store, wanted)
  return binding
    ? {
        state: 'measured' as const,
        agent: binding.agent,
        model: binding.model,
        effort: binding.effort,
        costMicros: binding.costMicros,
        activeMs: binding.activeMs,
        hardCostCap: binding.support.hardCostCap,
        expiresAt: binding.expiresAt,
        phase: binding.state,
        // The frozen plan keeps origin 'recorded' (immutable history); launched provenance is
        // this binding and each trial row's digest. Verdicts read 'launched' only when every
        // counted trial was sealed under this binding, so recorded or manual evidence can never
        // qualify downstream — only a launched verdict can (FAB-33).
        provenance: 'launched',
        qualification: 'launched-only',
        by: binding.by.id,
        at: binding.at
      }
    : { state: 'recorded' as const }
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
    measured: measuredSummary(store, wanted),
    payback: paybackOf(store, wanted),
    foldersElsewhere: all - experiment.folders,
    spentWithoutResult: spentWithoutResult(store, wanted)
  }
}

function taskOf(store: RecordedStore, wanted: string): string {
  const folder = folderOf(store, wanted)
  const { approval } = loadRecorded(store, folder.experimentId).value
  return taskText(store, approval?.datasetExperimentId ?? '', folder)
}

function readFolders(store: RecordedStore, wanted: string) {
  const { value } = loadRecorded(store, wanted)
  const plan = attemptPlan(store, wanted)
  return {
    experiment: describe(store, wanted),
    arms: recordedArms(value.file).map(({ id, name, setup }) => ({ id, name, setup })),
    asksForRepairs: value.file.baseline.strategy !== null,
    environment: value.file.environment,
    providers: value.file.providers,
    folders: plan ? shownFolders(store, plannedWork(plan), openFolders(store, wanted)) : []
  }
}

/**
 * The fixture report is a pure function of its seed, but building it runs seeded trials and
 * Git preparations: expensive enough that the panel must not recompute it per poll. One
 * in-flight build is shared, its result cached for the process, and a failure clears the
 * cache so the next read retries instead of replaying the error.
 */
let matchedRecoveryCache: Promise<MatchedRecoveryReport> | null = null

function matchedRecoveryCached(): Promise<MatchedRecoveryReport> {
  matchedRecoveryCache ??= matchedRecoveryReport().catch((error: unknown) => {
    matchedRecoveryCache = null
    throw error
  })
  return matchedRecoveryCache
}

export async function readExperiments(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
): Promise<object> {
  const input = readInput.parse(rawInput)
  if (input.view === 'matched-recovery') {
    return answer(async () => {
      if (!isEvaluator(context)) {
        throw new Error('scope_denied')
      }
      return matchedRecoveryCached()
    })
  }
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
          const shown = all.slice(0, LIST_LIMIT)
          const snapshot = deliverySnapshot(store, Date.now())
          return {
            counts: counts(store),
            folders: openFolderCount(store),
            experiments: shown.map(({ stateId }) => describe(store, stateId)),
            // Eligible first, then the rest by ID. Ordering grants nothing: no selection,
            // access or routing changes with it.
            paybackRanking: rankPayback(
              shown.flatMap(({ stateId }) =>
                paybackOf(store, stateId, input.volume, input.horizonMonths, snapshot)
              )
            ).slice(0, 12)
          }
        }
        case 'experiment':
          return readExperiment(store, input.experimentId)
        case 'folders':
          return readFolders(store, input.experimentId)
        case 'task':
          return textPart(taskOf(store, input.workspaceId), input.offset)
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
    if (input.action === 'approve-measured') {
      const support = await context.sessions
        .accessSupport({ projectKey: project, agent: input.agent })
        .catch(() => null)
      if (!support) {
        return { reasons: [decisionReason('measured_support_unknown', input.experimentId)] }
      }
      return openStore(async (store): Promise<object> => ({
        reasons: approveMeasuredRun(
          store,
          input.experimentId,
          { contracts: context.contracts, support },
          { agent: input.agent, model: input.model, effort: input.effort },
          by
        )
      }))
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
          if (loadMeasuredBinding(store, input.experimentId)) {
            throw new DatasetProblem('measured_mode')
          }
          return {
            experimentId: input.experimentId,
            opened: await openAttemptFolders(store, input.experimentId, deadline)
          }
        case 'take-results':
          return {
            experimentId: input.experimentId,
            ...(await takeResults(store, input.results, by))
          }
        case 'close-folder':
          await closeFolder(store, input.workspaceId, input.spentMicros)
          return { experimentId: folderOf(store, input.workspaceId).experimentId }
        case 'disable-measured':
          disableMeasuredRun(store, input.experimentId, Date.now())
          return { experimentId: input.experimentId }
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
