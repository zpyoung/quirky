import { z } from 'zod'
import {
  answer,
  isEvaluator,
  openDatasets,
  requireEvaluator,
  uploads,
  type DatasetContext,
  type Datasets,
  type WithProjectDb
} from '../dataset/dataset-commands'
import { DatasetProblem } from '../dataset/case-store'
import { behaviorSample } from '../seeds/behavior-sample'
import { sampleComparison } from '../seeds/sample-comparison'
import type { EvaluationsDb } from '../store/evaluations-db'
import { decideClaim, judgeBehavior } from './claim-judgement'
import { recordedReviewer } from './recorded-reviewer'
import { decideFinding, judgeExperiment } from './review-judgement'
import { parseReviewPlan, type ReviewPlan } from './review-plan'
import { describeExperiment, readExperiment, readReviewedCase, readUndecided } from './review-reads'
import { ReviewRuns } from './review-runs'
import { ReviewStore } from './review-store'
import {
  assertLivePlan,
  assertReadOnlyAccess,
  sessionFolders,
  sessionRefusals,
  sessionReviewer
} from './session-reviewer'

const EXPERIMENT_LIMIT = 50
const PANEL_WAIT_MS = 5000
const ADVANCE_MS = 20_000

const projectKey = z.string().min(1)
const reviewId = z.string().min(1).max(64)
const offset = z.number().int().nonnegative().default(0)
const note = z.string().trim().min(1).max(2000)

const readInput = z.discriminatedUnion('view', [
  z.strictObject({ projectKey, view: z.literal('list') }),
  z.strictObject({ projectKey, view: z.literal('experiment'), reviewId, offset }),
  z.strictObject({
    projectKey,
    view: z.literal('case'),
    reviewId,
    taskId: z.string().min(1).max(64),
    offset
  }),
  z.strictObject({ projectKey, view: z.literal('undecided'), reviewId })
])
const decision = {
  projectKey,
  action: z.literal('decide'),
  reviewId,
  groupId: z.string().max(64),
  note
}
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('add'), uploadId: z.string().min(1).max(64) }),
  z.strictObject({
    projectKey,
    action: z.literal('add-sample'),
    /** An older panel names none and means the first. */
    sample: z.enum(['reviewers', 'behavior']).optional()
  }),
  z.strictObject({
    projectKey,
    action: z.literal('approve'),
    reviewId,
    /** Of the plan the owner was looking at. */
    planDigest: z.string().max(64)
  }),
  z.strictObject({ projectKey, action: z.literal('continue'), reviewId }),
  z.strictObject({ projectKey, action: z.literal('stop'), reviewId }),
  z.strictObject({
    projectKey,
    action: z.literal('decide-claim'),
    reviewId,
    groupId: z.string().max(64),
    correct: z.boolean(),
    /** Empty when it is about none of them. */
    expectedIds: z.array(z.string().max(64)).max(20),
    note
  }),
  z.discriminatedUnion('verdict', [
    z.strictObject({ ...decision, verdict: z.enum(['new-defect', 'false-alarm']) }),
    z.strictObject({ ...decision, verdict: z.literal('defect'), defectId: z.string().max(64) })
  ])
])

const advancing = new Map<string, Promise<unknown>>()
const stopping = new Set<string>()
const isWorking = (wanted: string) => advancing.has(wanted)

export function resetReviews(): void {
  advancing.clear()
  stopping.clear()
}

const storeOf = (datasets: Datasets, db: EvaluationsDb) =>
  new ReviewStore(db, datasets.vault, datasets.cases.projectKey)

async function openRuns(
  context: DatasetContext,
  db: EvaluationsDb,
  project: string,
  wanted: string
) {
  const datasets = await openDatasets(context, db, project)
  const store = storeOf(datasets, db)
  const { plan } = store.get(wanted)
  if (plan.runner.kind === 'recorded') {
    return new ReviewRuns(datasets, store, (experiment) =>
      recordedReviewer(store.recordings(experiment.reviewId))
    )
  }
  const hosted = await openDatasets(context, db, project, {
    hostFolders: sessionFolders(context, project)
  })
  return new ReviewRuns(hosted, store, () => sessionReviewer(context, project))
}

/** Asked when a plan is added and again when it is approved, because the host can change. */
async function assertCanStart(
  context: DatasetContext,
  project: string,
  plan: ReviewPlan
): Promise<void> {
  if (plan.runner.kind === 'sessions') {
    assertLivePlan(plan)
    await assertReadOnlyAccess(context, project)
  }
}

const refusalsOf = (context: DatasetContext, { runner }: ReviewPlan) =>
  runner.kind === 'sessions' ? sessionRefusals(context.contracts) : []

/** One pass at a time for each experiment, whether the panel or the job asks. */
function advance(
  context: DatasetContext,
  project: string,
  wanted: string,
  withProjectDb: WithProjectDb,
  deadline = Date.now() + ADVANCE_MS
): Promise<unknown> {
  if (stopping.has(wanted)) {
    // A review started now would outlive its comparison, and so would its workspace.
    return Promise.resolve()
  }
  const running = advancing.get(wanted)
  if (running) {
    return running
  }
  const work = withProjectDb(project, async (db) => {
    const runs = await openRuns(context, db, project, wanted)
    await runs.advance(wanted, () => Date.now() < deadline && !stopping.has(wanted))
  }).finally(() => advancing.delete(wanted))
  advancing.set(wanted, work)
  return work
}

/** Goes on with approved experiments after a restart, or while no panel is open. */
export async function continueReviews(
  context: DatasetContext,
  projects: readonly string[],
  withProjectDb: WithProjectDb,
  deadline: number
): Promise<void> {
  for (const project of projects) {
    const approved = await withProjectDb(project, async (db) => {
      const hasWork = db.db
        .prepare(
          `SELECT 1 FROM reviewer_experiments WHERE project_key = ? AND state = 'approved'
           UNION ALL SELECT 1 FROM dataset_workspaces WHERE removed_at IS NULL LIMIT 1`
        )
        .get(project)
      if (!hasWork) {
        return []
      }
      // Opening the datasets is also what clears up after a crash.
      const store = storeOf(await openDatasets(context, db, project), db)
      return store.approvedIds()
    })
    for (const wanted of approved) {
      if (Date.now() >= deadline) {
        return
      }
      try {
        await advance(context, project, wanted, withProjectDb, deadline)
      } catch (error) {
        // Hidden tests go first, and the next pass tries again.
        if (!(error instanceof DatasetProblem && error.reason === 'tests_running')) {
          console.error('Could not go on with a reviewer comparison', wanted, error)
        }
      }
    }
  }
}

export function readReviews(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = readInput.parse(rawInput)
  return withProjectDb(input.projectKey, (db) =>
    answer(async () => {
      const datasets = await openDatasets(context, db, input.projectKey)
      const store = storeOf(datasets, db)
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        // A paired device gets counts only: a plan or a finding can quote a case.
        return { counts: store.stateCounts() }
      }
      switch (input.view) {
        case 'list':
          return {
            counts: store.stateCounts(),
            experiments: store
              .list()
              .slice(0, EXPERIMENT_LIMIT)
              .map((experiment) => describeExperiment(datasets, store, experiment, isWorking))
          }
        case 'experiment':
          return readExperiment(datasets, store, input.reviewId, input.offset, isWorking)
        case 'case':
          return readReviewedCase(datasets, store, input.reviewId, input.taskId, input.offset)
        case 'undecided':
          return readUndecided(datasets, store, input.reviewId)
      }
    })
  )
}

/** Reviews may outlast a command. They go on, and the panel asks again. */
function answerSoon(work: Promise<unknown>, first: Promise<unknown> = Promise.resolve()) {
  work.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  return answer(async () => {
    await first
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PANEL_WAIT_MS)
    })
    await Promise.race([work, waited])
    return { ok: true }
  }).finally(() => clearTimeout(timer))
}

export async function changeReviews(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  const by = requireEvaluator(context)
  const { projectKey: project } = input
  if (input.action === 'continue') {
    return answerSoon(advance(context, project, input.reviewId, withProjectDb))
  }
  if (input.action === 'stop') {
    const { reviewId: wanted } = input
    stopping.add(wanted)
    // Before the wait, so a restart can't lose it.
    const saved = withProjectDb(project, async (db) =>
      storeOf(await openDatasets(context, db, project), db).requestStop(wanted, 'by_owner')
    )
    const work = saved
      .then(() =>
        withProjectDb(project, async (db) => {
          await advancing.get(wanted)?.catch(() => {})
          await (await openRuns(context, db, project, wanted)).stop(wanted)
        })
      )
      .finally(() => stopping.delete(wanted))
    return answerSoon(work, saved)
  }
  return withProjectDb(project, (db) =>
    answer(async () => {
      const datasets = await openDatasets(context, db, project)
      const store = storeOf(datasets, db)
      switch (input.action) {
        case 'add':
        case 'add-sample': {
          const plan =
            input.action === 'add'
              ? parseReviewPlan(uploads.take(`${project}/${input.uploadId}`, 'invalid_plan'))
              : input.sample === 'behavior'
                ? behaviorSample()
                : sampleComparison
          const refusals = refusalsOf(context, plan)
          if (refusals.length === 0) {
            await assertCanStart(context, project, plan)
          }
          return { reviewId: store.add(plan, refusals, by) }
        }
        case 'approve': {
          const { plan, state } = store.get(input.reviewId)
          if (state === 'planned') {
            if (refusalsOf(context, plan).length > 0) {
              throw new DatasetProblem('reviewers_not_held')
            }
            await assertCanStart(context, project, plan)
          }
          new ReviewRuns(datasets, store, () => {
            throw new Error('Approval starts nothing')
          }).approve(input.reviewId, input.planDigest, by)
          return { ok: true }
        }
        case 'decide': {
          const experiment = store.get(input.reviewId)
          const judged = judgeExperiment(datasets.experiments, store, experiment)
          const ruling =
            input.verdict === 'defect'
              ? { verdict: input.verdict, defectId: input.defectId, note: input.note }
              : { verdict: input.verdict, note: input.note }
          decideFinding(store, experiment, judged, input.groupId, ruling, by)
          return { ok: true }
        }
        case 'decide-claim': {
          const experiment = store.get(input.reviewId)
          const judged = judgeExperiment(datasets.experiments, store, experiment)
          const behavior = judgeBehavior(datasets.experiments, store, experiment) ?? { claims: [] }
          const { groupId, correct, expectedIds, note: why } = input
          const ruling = { correct, expectedIds, note: why }
          decideClaim(store, experiment, judged, behavior, groupId, ruling, by)
          return { ok: true }
        }
      }
    })
  )
}
