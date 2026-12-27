import { z } from 'zod'
import {
  answer,
  isEvaluator,
  openDatasets,
  type DatasetContext,
  type WithProjectDb
} from '../dataset/dataset-commands'
import { DatasetProblem } from '../dataset/case-store'
import { sha256Schema, tokenSchema, type DecisionReason } from '../evidence/evidence-records'
import { ownerActor } from '../evidence/owner-actor'
import { recordedStore, type RecordedStore } from '../experiments/attempt-recording'
import type { SectionCommand } from '../section-commands'
import type { EvaluationsDb } from '../store/evaluations-db'
import { advanceAnalysis } from './analysis-run'
import { setSchedule } from './analysis-schedule'
import { ideaFor, TEMPLATE_AUTHOR } from './change-idea'
import { readFinding } from './analysis-record'
import { currentParentOf, draftFromFinding } from './draft-host'
import { countImprovements, readFindings, readProposal, readProposals } from './improvement-reads'
import { RunObservations } from '../store/run-observations'
import { WorkEvidenceStore } from '../work-evidence/work-evidence-store'
import { observeProject } from './observation-source'
import { lookForPatterns } from './pattern-analysis'
import type { ProposalCommand } from './proposal-command-events'
import { applyProposalCommand, decideProposal, type CommandAnswer } from './proposal-commands'
import { loadProposal, proposalKey } from './proposal-store'
import type { ProposalWork } from './proposal-work-ports'
import { sendProposalWork } from './proposal-work-settlement'
import { proposedSearch } from './proposed-search'
import { startComparison } from './shortlist-comparison'
import {
  mergeTraceIntoPipeline,
  traceObservationsFromRecords,
  type TraceCohortJoin
} from './trace-observations'
import type { AnalysisSnapshot } from './run-observation'
import { recordEnteredFamily, withdrawTaskFamily } from './task-families'

/** The host ends a command after 30 seconds. The job goes on with what is left. */
const ANALYSIS_MS = 15_000

const projectKey = z.string().min(1)
const cursor = z.string().max(128).nullable().default(null)
const epochMs = z.number().int().nonnegative()
const readInput = z.discriminatedUnion('view', [
  z.strictObject({ projectKey, view: z.literal('findings'), cursor }),
  z.strictObject({ projectKey, view: z.literal('list'), cursor }),
  z.strictObject({ projectKey, view: z.literal('proposal'), proposalId: tokenSchema })
])

const operationId = tokenSchema
const amount = z.number().int().positive()
const onProposal = {
  projectKey,
  proposalId: tokenSchema,
  operationId,
  /** What the person had on screen, so that nobody acts on something newer unseen. */
  expectedRevision: z.number().int().positive()
}
const commandInput = [
  z.strictObject({ ...onProposal, action: z.enum(['submit', 'queue', 'launch']) }),
  z.strictObject({ ...onProposal, action: z.literal('compare'), shownDigest: sha256Schema })
] as const
const decisionInput = [
  z.strictObject({
    ...onProposal,
    action: z.literal('authorize'),
    shownDigest: sha256Schema,
    budgetMicros: amount
  }),
  z.strictObject({
    ...onProposal,
    action: z.literal('dismiss'),
    shownDigest: sha256Schema,
    reason: z.string().trim().min(1).max(1000)
  })
] as const
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('analyze'), from: epochMs, to: epochMs }),
  z.strictObject({ projectKey, action: z.literal('schedule'), on: z.boolean() }),
  z.strictObject({
    projectKey,
    action: z.literal('record-family'),
    issueKeys: z.array(z.string().trim().min(1).max(256)).min(1).max(50)
  }),
  z.strictObject({ projectKey, action: z.literal('withdraw-family'), familyId: tokenSchema }),
  z.strictObject({
    projectKey,
    action: z.literal('draft'),
    operationId,
    findingId: sha256Schema,
    spendLimitMicros: amount,
    attemptCostMicros: amount,
    environment: z.string().trim().min(1).max(500),
    providers: z.string().trim().min(1).max(500),
    until: z.iso.date()
  }),
  ...commandInput,
  ...decisionInput
])
type ActInput = z.infer<typeof actInput>
type CommandInput = z.infer<(typeof commandInput)[number]>
type DecisionInput = z.infer<(typeof decisionInput)[number]>

const refused = (reasons: readonly DecisionReason[]) => ({
  reasons: reasons.map(({ code, subject }) => ({ code, subject }))
})

/**
 * The one scoped snapshot analyze and draft both read: pipeline observations with joined
 * trace signals merged in, revalidated against the records still held now. A session that
 * joins to more than one pipeline task is ambiguous and joins to none.
 */
function scopedSnapshot(db: EvaluationsDb, project: string, now: number): AnalysisSnapshot | null {
  const pipeline = observeProject(db, project, now)
  if (pipeline === null) {
    return null
  }
  const joinsBySession = new Map<string, Map<string, TraceCohortJoin>>()
  const runs = new RunObservations(db)
  for (const observation of pipeline.observations) {
    for (const stage of runs.stages(project, observation.runId)) {
      for (const { sessionId } of stage.sessions) {
        const joins = joinsBySession.get(sessionId) ?? new Map<string, TraceCohortJoin>()
        if (!joins.has(observation.taskId)) {
          joins.set(observation.taskId, {
            cohort: observation.cohort,
            familyId: observation.familyId,
            inputRevision: observation.inputRevision
          })
        }
        joinsBySession.set(sessionId, joins)
      }
    }
  }
  const uniqueTaskOfSession = new Map<string, string>()
  const cohortBySession = new Map<string, TraceCohortJoin>()
  for (const [sessionId, joins] of joinsBySession) {
    if (joins.size !== 1) {
      continue
    }
    const [taskId, join] = [...joins.entries()][0] ?? []
    if (taskId !== undefined && join !== undefined) {
      uniqueTaskOfSession.set(sessionId, taskId)
      cohortBySession.set(sessionId, join)
    }
  }
  const traced = traceObservationsFromRecords(new WorkEvidenceStore(db, project).records(), {
    projectKey: project,
    asOf: now,
    cohortOf: (sessionId) => (sessionId === null ? null : (cohortBySession.get(sessionId) ?? null))
  })
  return mergeTraceIntoPipeline(pipeline, traced, uniqueTaskOfSession)
}

function analyze(
  db: EvaluationsDb,
  { records }: RecordedStore,
  { projectKey: project, from, to }: Extract<ActInput, { action: 'analyze' }>,
  context: DatasetContext
) {
  const now = Date.now()
  const observed = scopedSnapshot(db, project, now)
  if (observed === null) {
    throw new DatasetProblem('no_outcome_rule')
  }
  const requestedBy = ownerActor(context)
  const window = { from, to: Math.min(to, now) }
  const started = lookForPatterns(
    records,
    project,
    observed,
    { trigger: 'manual', requestedBy, window },
    now
  )
  if (!started.ok) {
    return refused(started.reasons)
  }
  const clock = { now: Date.now, deadline: now + ANALYSIS_MS }
  return { ok: true, progress: advanceAnalysis(records, started.key, clock), isNew: started.isNew }
}

async function draft(
  context: DatasetContext,
  db: EvaluationsDb,
  store: RecordedStore,
  input: Extract<ActInput, { action: 'draft' }>
) {
  const { projectKey: project, findingId } = input
  const finding = readFinding(store.records, project, findingId)
  const idea = finding && ideaFor(finding.pattern.id, input)
  if (!idea) {
    throw new DatasetProblem('finding_unknown')
  }
  const observed = scopedSnapshot(db, project, Date.now())
  const drafted = await draftFromFinding(
    context,
    store,
    { operationId: input.operationId, findingId, idea },
    { proposer: TEMPLATE_AUTHOR, observed }
  )
  return drafted.ok
    ? { ok: true, kind: drafted.kind, proposalId: drafted.proposalId, ...refused(drafted.reasons) }
    : { kind: drafted.kind, ...refused(drafted.reasons) }
}

const commandOf = (input: Exclude<CommandInput, { action: 'compare' }>): ProposalCommand =>
  input.action === 'queue' ? { type: input.action, plan: null } : { type: input.action }

/** The request for work is saved before it goes out, so a crash here sends nothing twice. */
async function command(
  context: DatasetContext,
  store: RecordedStore,
  work: ProposalWork,
  input: CommandInput
): Promise<CommandAnswer> {
  const { records } = store
  const actor = ownerActor(context)
  const { projectKey: project, proposalId, action, operationId: id, expectedRevision } = input
  const key = proposalKey(project, proposalId)
  const proposal = loadProposal(records, key)?.proposal
  const currentParent =
    !proposal || action === 'submit' ? null : await currentParentOf(context, project, proposal)
  const searchAvailable = proposal !== undefined && proposedSearch(store, proposal, id) !== null
  const request = { operationId: id, expectedRevision }
  const host = { actor, facts: { currentParent, searchAvailable }, now: Date.now() }
  const done =
    input.action === 'compare'
      ? startComparison(store, key, { ...request, shownDigest: input.shownDigest }, host)
      : applyProposalCommand(records, key, { ...request, command: commandOf(input) }, host)
  if (done.ok && done.work !== null) {
    await sendProposalWork(records, key, work, done.work, { now: Date.now })
  }
  return done
}

/** The person comes from the panel route itself, never from anything in the request. */
function decide(
  context: DatasetContext,
  { records }: RecordedStore,
  input: DecisionInput
): CommandAnswer {
  const { projectKey: project, proposalId, expectedRevision, shownDigest } = input
  const now = Date.now()
  return decideProposal(
    records,
    proposalKey(project, proposalId),
    {
      operationId: input.operationId,
      expectedRevision,
      decision:
        input.action === 'authorize'
          ? { type: input.action, shownDigest, budgetMicros: input.budgetMicros }
          : { type: input.action, shownDigest, reason: input.reason }
    },
    { actor: { kind: 'user', id: ownerActor(context).id }, via: 'desktop-panel', decidedAt: now },
    now
  )
}

const openStore = async (
  context: DatasetContext,
  db: EvaluationsDb,
  project: string,
  createKey = false
) => recordedStore(await openDatasets(context, db, project, { createKey }))

export const readImprovements: SectionCommand = async (
  context,
  rawInput,
  withProjectDb: WithProjectDb
) => {
  const input = readInput.parse(rawInput)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const store = await openStore(context, db, project)
      const { records } = store
      if (!isEvaluator(context)) {
        if (input.view !== 'findings') {
          throw new Error('scope_denied')
        }
        return countImprovements(records, project)
      }
      if (input.view === 'findings') {
        return readFindings(db, records, project, input.cursor)
      }
      if (input.view === 'list') {
        return readProposals(records, project, input.cursor)
      }
      const found = await readProposal(store, input.proposalId, ownerActor(context), Date.now())
      if (found === null) {
        throw new DatasetProblem('proposal_unknown')
      }
      return found
    })
  )
}

export const changeImprovements =
  (workFor: (store: RecordedStore) => ProposalWork): SectionCommand =>
  async (context, rawInput, withProjectDb: WithProjectDb) => {
    const input = actInput.parse(rawInput)
    const by = ownerActor(context)
    const { projectKey: project } = input
    return withProjectDb(project, (db) =>
      answer<object>(async () => {
        const store = await openStore(context, db, project, true)
        switch (input.action) {
          case 'analyze':
            return analyze(db, store, input, context)
          case 'schedule':
            setSchedule(store.records, project, { on: input.on, by }, Date.now())
            return { ok: true }
          case 'record-family': {
            const recorded = recordEnteredFamily(db, project, input.issueKeys, by, Date.now())
            return recorded.ok ? { ok: true } : refused(recorded.reasons)
          }
          case 'withdraw-family': {
            const withdrawn = withdrawTaskFamily(db, project, input.familyId, by, Date.now())
            return withdrawn.ok ? { ok: true } : refused(withdrawn.reasons)
          }
          case 'draft':
            return draft(context, db, store, input)
          case 'authorize':
          case 'dismiss': {
            const decided = decide(context, store, input)
            return decided.ok ? { ok: true, status: decided.status } : refused(decided.reasons)
          }
          default: {
            const done = await command(context, store, workFor(store), input)
            return done.ok ? { ok: true, status: done.status } : refused(done.reasons)
          }
        }
      })
    )
  }
