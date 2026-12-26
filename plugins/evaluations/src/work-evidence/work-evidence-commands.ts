import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  answer,
  isEvaluator,
  requireEvaluator,
  uploads,
  type WithProjectDb
} from '../dataset/dataset-commands'
import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import { StoredLoops } from '../loops/loop-store'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { sharedCharges, totalCharges } from '../outcomes/outcome-report'
import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { evaluationChats } from './evaluation-chats'
import { importWork } from './work-import'
import { expireTraces, WorkEvidenceStore } from './work-evidence-store'
import { workEvidenceFile } from './work-record'
import { workReport } from './work-report'
import { workTasks, type WorkTask } from './work-tasks'

const TASK_PAGE = 25
const ATTEMPTS_SHOWN = 50
const CHECK_BUDGET_MS = 10_000

const projectKey = z.string().min(1)
const readInput = z.discriminatedUnion('view', [
  z.strictObject({
    projectKey,
    view: z.literal('report'),
    state: z.enum(['verified', 'failed', 'unknown']).nullable().default(null),
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({ projectKey, view: z.literal('task'), taskId: z.string().min(1).max(2048) })
])
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('follow'), on: z.boolean() }),
  z.strictObject({ projectKey, action: z.literal('check') }),
  z.strictObject({ projectKey, action: z.literal('import'), uploadId: z.string().min(1).max(64) }),
  z.strictObject({ projectKey, action: z.literal('forget'), source: z.enum(['benchmark', 'all']) })
])

/** Only a person reads this. An agent's caller could learn from it what it is being checked on. */
function requirePerson({ invocation }: Context): void {
  if (invocation?.kind !== 'desktop' && invocation?.kind !== 'paired-device') {
    throw new Error('scope_denied')
  }
}

export function readWork(db: EvaluationsDb, project: string) {
  const observations = new RunObservations(db)
  const records = new WorkEvidenceStore(db, project).records()
  const ledger = new OutcomeLedger(db, project)
  const known = ledger.records()
  const { tasks, apart } = workTasks({
    records,
    ledger: known,
    runs: observations.runs(project),
    stagesOf: (runId) => observations.stages(project, runId),
    loopsByIssue: new StoredLoops(db, project).loopsByIssue(),
    isOfEvaluation: evaluationChats(db)
  })
  const isFollowed = ledger.tracking().on && observations.observation(project).observing
  return {
    tasks,
    apart,
    report: workReport(tasks, records, isFollowed),
    issueIds: new Map(known.issues.map(({ key, id }) => [key, id]))
  }
}

const costOf = (task: WorkTask) => totalCharges(sharedCharges([task.charges]))

type IssueIds = ReadonlyMap<string, string>

const taskRow = (task: WorkTask, issueIds: IssueIds) => ({
  id: task.id,
  benchmark: task.benchmark,
  kinds: [...new Set(task.units.map(({ kind }) => kind))],
  state: task.state,
  reason: task.reason,
  firstPass: task.firstPass,
  delivery: task.delivery,
  escaped: task.escaped,
  attempts: task.attempts.length,
  startedAt: task.startedAt,
  issues: task.issues.map((key) => issueIds.get(key) ?? key),
  pullRequests: task.pullRequests,
  cost: costOf(task)
})

const taskDetail = (task: WorkTask, issueIds: IssueIds) => ({
  ...taskRow(task, issueIds),
  interventions: task.interventions,
  corrections: task.corrections,
  minutes: task.minutes,
  elapsedMs: task.elapsedMs,
  steps: task.attempts.slice(0, ATTEMPTS_SHOWN).map((attempt) => ({
    id: attempt.id,
    startedAt: attempt.startedAt,
    end: attempt.end,
    verdict: attempt.verdict,
    trace: attempt.trace,
    cost: totalCharges(attempt.charges)
  }))
})

export async function readWorkEvidence(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = readInput.parse(rawInput)
  requirePerson(context)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      expireTraces(db, Date.now())
      const { tasks, apart, report, issueIds } = readWork(db, project)
      if (input.view === 'task') {
        const task = tasks.find(({ id }) => id === input.taskId)
        if (!task) {
          throw new DatasetProblem('work_task_unknown')
        }
        return { task: taskDetail(task, issueIds) }
      }
      const matching = tasks.filter(({ state }) => input.state === null || state === input.state)
      return {
        canManage: isEvaluator(context),
        source: new WorkEvidenceStore(db, project).importState(),
        isObserving: new RunObservations(db).observation(project).observing,
        tracksDelivery: new OutcomeLedger(db, project).tracking().on,
        apart,
        ...report,
        tasks: matching
          .slice(input.offset, input.offset + TASK_PAGE)
          .map((task) => taskRow(task, issueIds)),
        matching: matching.length,
        offset: input.offset,
        pageSize: TASK_PAGE
      }
    })
  )
}

function importFile(db: EvaluationsDb, project: string, file: unknown) {
  const parsed = workEvidenceFile.safeParse(file)
  if (!parsed.success) {
    throw new DatasetProblem('invalid_work_file')
  }
  const { records } = parsed.data
  // What a chat did comes from the host alone, or a file could claim that it was verified.
  if (records.some(({ source, task }) => source !== 'benchmark' || task === null)) {
    throw new DatasetProblem('invalid_work_file')
  }
  const store = new WorkEvidenceStore(db, project)
  const counts = { saved: 0, duplicate: 0, conflict: 0 }
  store.transaction(() => {
    for (const record of records) {
      counts[store.save(record, canonicalDigest('work-record', record), Date.now())] += 1
    }
  })
  return { imported: counts }
}

export async function changeWorkEvidence(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  requireEvaluator(context)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const store = new WorkEvidenceStore(db, project)
      if (input.action === 'import') {
        return importFile(
          db,
          project,
          uploads.take(`${project}/${input.uploadId}`, 'invalid_work_file')
        )
      }
      if (input.action === 'follow') {
        store.follow(input.on)
      }
      if (input.action === 'forget') {
        store.forget(input.source)
      }
      const deadline = Date.now() + CHECK_BUDGET_MS
      try {
        return { outcome: await importWork(context, db, project, { now: Date.now, deadline }) }
      } catch (error) {
        // The step tries again in a minute, and the panel shows that this one failed.
        console.error('Could not import work', project, error)
        return { outcome: 'failed' }
      }
    })
  )
}
