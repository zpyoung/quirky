import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import { decisionReason, type Actor, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import type { Approval } from './approval-checks'
import { deploymentsOf, listInCohort } from './cohort-deployments'
import {
  actionEventId,
  changeDeployment,
  refuse,
  type DeploymentDraft,
  type EventBody,
  type Result
} from './deployment-change'
import type { DeploymentPorts } from './deployment-check'
import { deploymentDigest, deploymentSchema } from './deployment-record'
import { openDeployment } from './deployment-state'
import { readOwner, recordAssignments, sendSelection, totalUsage } from './selection-exchange'
import { NO_REPORT, readOutcomes, recordReport, type OutcomeReport } from './outcome-reading'
import type { Clock } from './outside-calls'
import type { QualificationEvidence } from './qualification'
import type { OwnerReading } from './selection-owner'
import { openShadowLedger } from './shadow-ledger'
import { DEPLOYMENT, deploymentKey, readDeployment, recordOf } from './stored-deployment'

/** The kind under which the experiment runner stores its verdicts. */
export const VERDICT_DOCUMENT = 'verdict'
const STOP_EVENTS = ['rollback', 'disable', 'cancel']

/** What a person's screen sends along: a repeat has the same ID, and a stale screen is refused. */
export type Action = { operationId: string; expectedRevision: number }

export type OpenedDeployment =
  | { ok: true; replayed?: true; key: StateKey; digest: string; advisories: DecisionReason[] }
  | { ok: false; reasons: DecisionReason[] }

/**
 * The ID comes from the operation, whatever ID the draft has: an owner that kept its receipts would
 * otherwise answer a new deployment with the commands of a deleted one. `actor` comes from whoever
 * received the call and never from its input, and can't approve what it created.
 */
export function createDeployment(
  records: EvaluationRecords,
  input: { projectKey: string; operationId: string; draft: Record<string, unknown> },
  actor: Actor,
  now: number
): OpenedDeployment {
  const { projectKey, operationId, draft } = input
  const refused = (code: string): OpenedDeployment => ({
    ok: false,
    reasons: [decisionReason(code, operationId)]
  })
  const id = `deployment_${canonicalDigest('deployment-operation', [projectKey, operationId]).slice(0, 40)}`
  const parsed = deploymentSchema.safeParse({ ...draft, id, createdBy: actor })
  if (!parsed.success) {
    return refused('deployment_malformed')
  }
  const deployment = parsed.data
  const { cohort } = deployment
  if (cohort.projectKey !== projectKey) {
    return refused('cohort_other_project')
  }
  const key = deploymentKey(projectKey, id)
  const digest = deploymentDigest(deployment)
  return records.transaction(() => {
    // a repeat that asks for something else can be in another cohort
    const own = records.state(key) === null ? [] : [key]
    const others = deploymentsOf(records, cohort, deployment.candidate.configuration).filter(
      ({ stateId }) => stateId !== id
    )
    const opened = openDeployment(
      deployment,
      [...own, ...others].map((other) => readDeployment(records, other).lifecycle)
    )
    if (!opened.ok) {
      return opened
    }
    const { advisories, replayed, state: lifecycle } = opened
    if (replayed) {
      return { ok: true, replayed, key, digest, advisories }
    }
    records.putDocument(projectKey, DEPLOYMENT, digest, deployment, now)
    records.openState(key, {
      documentDigest: digest,
      state: recordOf({ lifecycle, shadow: openShadowLedger(deployment) }),
      at: now
    })
    listInCohort(records, deployment, now)
    return { ok: true, key, digest, advisories }
  })
}

type Decision = Action &
  Pick<Approval, 'kind' | 'phase' | 'decision' | 'subjectDigest' | 'expiresAt'> & {
    /** When it was decided. That can be earlier than now, and then newer evidence wasn't seen. */
    decidedAt: number
  }

/**
 * `actor` comes from whoever received the call and never from its input. An owner's approval needs a
 * person, so nothing that an agent sends can stand in for one.
 */
export function recordDecision(
  records: EvaluationRecords,
  key: StateKey,
  decision: Decision,
  actor: Actor,
  now: number
): Result {
  const { operationId, expectedRevision, decidedAt, ...terms } = decision
  if (terms.kind === 'owner' && actor.kind !== 'user') {
    return refuse('owner_is_not_a_user', actor.id)
  }
  return changeDeployment(records, key, now, (draft) => {
    const known = draft.lifecycle.approvals.find(({ id }) => id === operationId)
    if (!known && draft.revision !== expectedRevision) {
      return refuse('state_changed', key.stateId)
    }
    if (!known && terms.expiresAt <= now && terms.decision === 'approved') {
      return refuse('approval_expired', operationId)
    }
    return draft.fold({
      type: 'approve',
      approval: {
        version: 1,
        id: operationId,
        ...terms,
        actor,
        grantedAt: known?.grantedAt ?? Math.min(decidedAt, now)
      }
    })
  })
}

type Step =
  | { type: 'start-shadow' }
  | { type: 'start-limited'; evidence: QualificationEvidence }
  | { type: 'promote' }

/** Null when the action is new. A promotion that ended the trial instead is no success. */
function repeated(draft: DeploymentDraft, operationId: string, step: Step): Result | null {
  const eventId = actionEventId(operationId)
  const entry = draft.lifecycle.history.find(({ event }) => event.eventId === eventId)
  if (!entry) {
    return null
  }
  const asked = Object.fromEntries(
    Object.entries(entry.event).filter(([name]) => Object.hasOwn(step, name))
  )
  return canonicalJson(asked) !== canonicalJson(step)
    ? refuse('operation_conflict', operationId)
    : step.type === 'promote' && entry.to !== 'promoting'
      ? { ok: false, reasons: entry.reasons }
      : { ok: true, replayed: true, reasons: [] }
}

function bodyOf(step: Step, reading: OwnerReading, draft: DeploymentDraft): EventBody {
  const { selection, providers } = reading
  return step.type === 'promote'
    ? { ...step, selection, providers, usage: totalUsage(draft, reading) }
    : { ...step, selection }
}

/** A verdict counts only when our own runner stored it. */
function isRecordedVerdict(
  records: EvaluationRecords,
  { projectKey }: StateKey,
  { verdict }: QualificationEvidence
): boolean {
  return (
    verdict === null ||
    records.document(projectKey, VERDICT_DOCUMENT, evaluationVerdictDigest(verdict)) !== null
  )
}

function takeStep(
  draft: DeploymentDraft,
  step: Step,
  operationId: string,
  reading: OwnerReading,
  report: OutcomeReport
): Result {
  const { phase } = draft.lifecycle
  // a run or an outcome that came meanwhile belongs to the evidence
  recordAssignments(draft, reading)
  const unread = recordReport(draft, report).filter(({ code }) => code !== 'outcome_stale')
  if (draft.lifecycle.phase !== phase) {
    return { ok: false, reasons: draft.lifecycle.reasons }
  }
  if (unread.length > 0) {
    return { ok: false, reasons: unread }
  }
  const result = draft.fold(bodyOf(step, reading, draft), operationId)
  return step.type === 'promote' && draft.lifecycle.phase !== 'promoting'
    ? { ok: false, reasons: result.reasons }
    : result
}

/**
 * Moves a deployment forward, on what the execution owner and, for a promotion, the outcomes say now.
 * The approvals must be recorded already. A command is sent only after the change that needs it is
 * saved. A repeat sends nothing: `checkDeployment` first finds out what became of the command.
 */
export async function advancePhase(
  records: EvaluationRecords,
  { owner, outcomes }: Pick<DeploymentPorts, 'owner' | 'outcomes'>,
  key: StateKey,
  { operationId, expectedRevision }: Action,
  step: Step,
  clock: Clock
): Promise<Result> {
  const { lifecycle: before } = readDeployment(records, key)
  const reading = await readOwner(owner, before)
  const report =
    step.type === 'promote'
      ? await readOutcomes(outcomes, [...before.assignments, ...(reading?.assignments ?? [])])
      : NO_REPORT
  const { result, isCommandNew } = changeDeployment(records, key, clock.now(), (draft) => {
    const { command } = draft.lifecycle
    const settle = (settled: Result) => ({
      result: settled,
      isCommandNew: draft.lifecycle.command !== command
    })
    const earlier = repeated(draft, operationId, step)
    if (earlier) {
      return settle(earlier)
    }
    if (draft.revision !== expectedRevision) {
      return settle(refuse('state_changed', key.stateId))
    }
    if (reading === null) {
      return settle(refuse('owner_unreachable'))
    }
    if (step.type === 'start-limited' && !isRecordedVerdict(records, key, step.evidence)) {
      return settle(refuse('verdict_not_recorded', step.evidence.verdict?.id))
    }
    return settle(takeStep(draft, step, operationId, reading, report))
  })
  if (isCommandNew) {
    await sendSelection(records, owner, key, clock)
  }
  return result
}

function stopDraft(
  draft: DeploymentDraft,
  type: 'rollback' | 'disable' | 'cancel',
  operationId: string,
  actor: Actor
): Result {
  const eventId = actionEventId(operationId)
  const event = draft.lifecycle.history.find((entry) => entry.event.eventId === eventId)?.event
  if (event) {
    return STOP_EVENTS.includes(event.type)
      ? { ok: true, replayed: true, reasons: [] }
      : refuse('operation_conflict', operationId)
  }
  return draft.fold({ type, actor }, operationId)
}

/**
 * Ends a deployment in any phase, at once and without asking the execution owner, which may be
 * unreachable. `checkDeployment` sends the restore until it lands. It takes no revision: a stop can
 * only return to the approved prior, so an old screen must not hold it up.
 */
export function stopDeployment(
  records: EvaluationRecords,
  key: StateKey,
  operationId: string,
  actor: Actor,
  now: number
): Result {
  return changeDeployment(records, key, now, (draft) => {
    const { phase } = draft.lifecycle
    const type = phase === 'draft' || phase === 'shadow' ? 'cancel' : 'rollback'
    return stopDraft(draft, type, operationId, actor)
  })
}

/**
 * Turns all experiments of a project off. Promoted candidates are ordinary pipelines and stay. One
 * record that can't be read doesn't keep the others running.
 */
export function disableTrials(
  records: EvaluationRecords,
  projectKey: string,
  operationId: string,
  actor: Actor,
  now: number
): { key: StateKey; result: Result }[] {
  return records.openStates(projectKey, DEPLOYMENT).flatMap((key) => {
    try {
      const result = changeDeployment(records, key, now, (draft): Result | null => {
        const { phase } = draft.lifecycle
        const isOver = ['promoted', 'rolling-back', 'rolled-back', 'stopped', 'cancelled']
        return isOver.includes(phase) ? null : stopDraft(draft, 'disable', operationId, actor)
      })
      return result === null ? [] : [{ key, result }]
    } catch (error) {
      const code = error instanceof Error ? error.message : 'deployment_unreadable'
      return [{ key, result: refuse(code, key.stateId) }]
    }
  })
}
