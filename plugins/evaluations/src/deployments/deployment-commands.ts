import { z } from 'zod'
import {
  answer,
  isEvaluator,
  uploads,
  type DatasetContext,
  type WithProjectDb
} from '../dataset/dataset-commands'
import { DatasetProblem, holdsSealedCases } from '../dataset/case-store'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import {
  isSameActor,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { ownerActor } from '../evidence/owner-actor'
import { EXPERIMENT, openRun } from '../experiments/experiment-run'
import { storedVerdicts } from '../experiments/experiment-results'
import type { EvaluationRecords } from '../records/evaluation-records'
import type { EvaluationsDb } from '../store/evaluations-db'
import { openRecords } from '../records/sealed-records'
import { freezeDeploymentPlan } from './deployment-plan'
import { deploymentAdmission, liveAdmissionKey, snapshotOf } from './deployment-admission'
import {
  approveLiveTrial,
  assignUnit,
  DEPLOYMENT,
  deploymentKey,
  loadDeployment,
  openDeployment,
  qualifyDeployment,
  recordOutcome,
  rollbackDeployment,
  stopDeployment,
  type DeploymentState
} from './deployment-store'

const LIST_LIMIT = 50
const ASSIGNMENTS_SHOWN = 20
const EVENTS_SHOWN = 30

const projectKey = z.string().min(1)
const deploymentId = tokenSchema
const outcomeKind = z.enum(['agree', 'disagree', 'critical', 'passed', 'failed'])

const readInput = z.discriminatedUnion('view', [
  z.strictObject({ projectKey, view: z.literal('list') }),
  z.strictObject({
    projectKey,
    view: z.literal('deployment'),
    deploymentId,
    offset: z.number().int().nonnegative().default(0)
  })
])

const actInput = z.discriminatedUnion('action', [
  z.strictObject({
    projectKey,
    action: z.literal('add'),
    uploadId: z.string().min(1).max(64)
  }),
  z.strictObject({
    projectKey,
    action: z.literal('qualify'),
    deploymentId,
    verdictId: tokenSchema
  }),
  z.strictObject({ projectKey, action: z.literal('approve-live'), deploymentId }),
  z.strictObject({
    projectKey,
    action: z.literal('assign'),
    deploymentId,
    unitId: tokenSchema,
    // Accepted only so an older panel keeps working; the value is never trusted as an observation.
    providersDigest: sha256Schema.nullable().default(null)
  }),
  z.strictObject({
    projectKey,
    action: z.literal('record-outcome'),
    deploymentId,
    unitId: tokenSchema,
    kind: outcomeKind,
    costMicros: z.number().int().nonnegative().nullable()
  }),
  z.strictObject({ projectKey, action: z.literal('rollback'), deploymentId }),
  z.strictObject({ projectKey, action: z.literal('stop'), deploymentId }),
  // Immediate off (FAB-81): latches the admission gate before any database is opened, so it
  // holds while the store is unreachable. The durable stopped phase is saved by `stop`.
  z.strictObject({ projectKey, action: z.literal('kill-switch'), deploymentId }),
  z.strictObject({
    projectKey,
    action: z.literal('dry-run-admit'),
    deploymentId,
    unitId: tokenSchema,
    operationId: tokenSchema,
    hasActiveCorrection: z.boolean().nullable()
  })
])

async function openedRecords({ secrets }: DatasetContext, db: EvaluationsDb) {
  return openRecords(db, await EvaluatorVault.open(secrets, holdsSealedCases(db)))
}

const refused = (reasons: readonly DecisionReason[]) => ({
  reasons: reasons.map(({ code, subject }) => ({ code, subject }))
})

/** Every stored verdict of the project, wherever its experiment keeps it. */
export function findVerdict(records: EvaluationRecords, project: string, verdictId: string) {
  const keys = [
    ...records.openStates(project, EXPERIMENT),
    ...records.closedStates(project, EXPERIMENT)
  ]
  for (const key of keys) {
    const run = openRun(records, key)?.run
    if (!run) {
      continue
    }
    const found = storedVerdicts(records, project, run.frozen.digest).find(
      ({ id }) => id === verdictId
    )
    if (found) {
      return found
    }
  }
  return null
}

function summarize(
  { plan, phase, selectionDigest, qualified, assignments, spentKnownMicros }: DeploymentState,
  id: string
) {
  return {
    deploymentId: id,
    name: plan.name,
    phase,
    isCandidateSelected: selectionDigest === plan.candidateDigest,
    isQualified: qualified !== null,
    assignments: assignments.length,
    spentKnownMicros
  }
}

function describe(
  records: EvaluationRecords,
  project: string,
  state: DeploymentState,
  offset: number
) {
  const blockers: DecisionReason[] = []
  if (state.stopReason) {
    blockers.push(state.stopReason)
  }
  if (state.qualified === null) {
    blockers.push({
      code: 'deployment_not_qualified',
      subject: state.deploymentId,
      evidenceIds: []
    })
  }
  return {
    deploymentId: state.deploymentId,
    name: state.plan.name,
    phase: state.phase,
    isCandidateSelected: state.selectionDigest === state.plan.candidateDigest,
    candidateDigest: state.plan.candidateDigest,
    priorDigest: state.plan.priorDigest,
    providersDigest: state.providersDigest,
    scoringDigest: state.plan.scoring.digest,
    shortlistDigest: state.plan.shortlistDigest,
    budget: state.plan.budget,
    minimumUnits: state.plan.minimumUnits,
    liveTrialPercent: state.plan.liveTrialPercent,
    qualified: state.qualified && {
      verdictId: state.qualified.verdictId,
      by: state.qualified.by.id,
      at: state.qualified.at
    },
    liveApproved: state.liveApproved && { by: state.liveApproved.by.id, at: state.liveApproved.at },
    stopReason: state.stopReason && {
      code: state.stopReason.code,
      subject: state.stopReason.subject
    },
    blockers: blockers.map(({ code, subject }) => ({ code, subject })),
    spentKnownMicros: state.spentKnownMicros,
    unknownOutcomes: state.unknownOutcomes,
    pageSize: ASSIGNMENTS_SHOWN,
    assignments: state.assignments
      .slice(offset, offset + ASSIGNMENTS_SHOWN)
      .map(({ unitId, arm, outcome }) => ({
        unitId,
        arm,
        outcome: outcome && {
          kind: outcome.kind,
          costMicros: outcome.costMicros,
          afterRollback: outcome.afterRollback
        }
      })),
    assignmentCount: state.assignments.length,
    events: state.events.slice(-EVENTS_SHOWN).map(({ type, at, by, subject }) => ({
      type,
      at,
      by: by.id,
      subject
    })),
    verdicts: verdictIndex(records, project)
  }
}

function verdictIndex(records: EvaluationRecords, project: string) {
  const keys = [
    ...records.openStates(project, EXPERIMENT),
    ...records.closedStates(project, EXPERIMENT)
  ]
  return keys.flatMap((key) => {
    const run = openRun(records, key)?.run
    return run
      ? storedVerdicts(records, project, run.frozen.digest).map(
          ({ id, outcome, nature, origin }) => ({
            id,
            outcome,
            nature,
            origin
          })
        )
      : []
  })
}

export async function readDeployments(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = readInput.parse(rawInput)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const records = await openedRecords(context, db)
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        return { count: records.openStates(project, DEPLOYMENT).length }
      }
      if (input.view === 'list') {
        const keys = records.openStates(project, DEPLOYMENT).toReversed()
        return {
          count: keys.length,
          deployments: keys.slice(0, LIST_LIMIT).map((key) => {
            try {
              const loaded = loadDeployment(records, key)
              return loaded === null
                ? { deploymentId: key.stateId, isDamaged: true }
                : summarize(loaded.state, key.stateId)
            } catch {
              return { deploymentId: key.stateId, isDamaged: true }
            }
          })
        }
      }
      const key = deploymentKey(project, input.deploymentId)
      const loaded = loadDeployment(records, key)
      if (loaded === null) {
        throw new DatasetProblem('deployment_unknown')
      }
      return describe(records, project, loaded.state, input.offset)
    })
  )
}

export async function changeDeployments(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  const by = ownerActor(context)
  const { projectKey: project } = input
  if (input.action === 'kill-switch') {
    deploymentAdmission.disable(liveAdmissionKey(project, input.deploymentId))
    return { ok: true, isDisabled: true }
  }
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const records = await openedRecords(context, db)
      const now = Date.now()
      switch (input.action) {
        case 'add': {
          const file = uploads.take(`${project}/${input.uploadId}`, 'invalid_deployment')
          const frozen = freezeDeploymentPlan(file)
          if (!frozen.ok) {
            return refused(frozen.reasons)
          }
          // The reviewer in the file must be the person acting now, never a forged actor:
          // only that reviewer can qualify or approve this deployment live later.
          if (!isSameActor(frozen.frozen.plan.reviewer.actor, by)) {
            return refused([
              {
                code: 'deployment_reviewer_not_caller',
                subject: frozen.frozen.plan.reviewer.decisionId,
                evidenceIds: []
              }
            ])
          }
          const opened = openDeployment(records, project, frozen.frozen, now)
          return opened.ok
            ? { ok: true, deploymentId: frozen.frozen.plan.deploymentId }
            : refused(opened.reasons)
        }
        case 'qualify': {
          const verdict = findVerdict(records, project, input.verdictId)
          if (!verdict) {
            throw new DatasetProblem('verdict_unknown')
          }
          const done = qualifyDeployment(
            records,
            deploymentKey(project, input.deploymentId),
            verdict,
            by,
            now
          )
          return done.ok ? { ok: true } : refused(done.reasons)
        }
        case 'approve-live': {
          const done = approveLiveTrial(
            records,
            deploymentKey(project, input.deploymentId),
            by,
            now
          )
          return done.ok ? { ok: true } : refused(done.reasons)
        }
        case 'assign': {
          // This command path cannot observe which provider is available today: a historical
          // verdict digest proves nothing about the present. New live assignments are therefore
          // unavailable here (no mutation, no provider call); only the store-level execution
          // owner, holding a genuine current observation, may pin them. Replays of an already
          // pinned unit and non-acting shadow assignments keep working. Any providersDigest in
          // the request is legacy panel input and is ignored.
          const state =
            loadDeployment(records, deploymentKey(project, input.deploymentId))?.state ?? null
          const isPinned = state?.assignments.some((entry) => entry.unitId === input.unitId)
          if (state?.phase === 'trial' && isPinned !== true) {
            return refused([
              {
                code: 'deployment_live_assignment_unavailable',
                subject: input.deploymentId,
                evidenceIds: []
              }
            ])
          }
          const done = assignUnit(
            records,
            deploymentKey(project, input.deploymentId),
            input.unitId,
            by,
            now,
            null
          )
          return done.ok ? { ok: true, arm: done.assignment.arm } : refused(done.reasons)
        }
        case 'record-outcome': {
          const done = recordOutcome(
            records,
            deploymentKey(project, input.deploymentId),
            input.unitId,
            { kind: input.kind, costMicros: input.costMicros },
            by,
            now
          )
          return done.ok ? { ok: true } : refused(done.reasons)
        }
        case 'rollback': {
          const done = rollbackDeployment(
            records,
            deploymentKey(project, input.deploymentId),
            by,
            now
          )
          return done.ok ? { ok: true } : refused(done.reasons)
        }
        case 'stop': {
          const done = stopDeployment(records, deploymentKey(project, input.deploymentId), by, now)
          return done.ok ? { ok: true } : refused(done.reasons)
        }
        case 'dry-run-admit': {
          // Decides only: enables nothing, assigns nothing, spends nothing. This path cannot
          // observe today's providers, so a live snapshot here fails closed on unknown
          // providers; the execution owner holding a genuine observation uses the same gate.
          const loaded = loadDeployment(records, deploymentKey(project, input.deploymentId))
          const state = loaded?.state ?? null
          const verdict = state?.qualified
            ? findVerdict(records, project, state.qualified.verdictId)
            : null
          const decision = deploymentAdmission.admit({
            admissionKey: liveAdmissionKey(project, input.deploymentId),
            deploymentId: input.deploymentId,
            unitId: input.unitId,
            operationId: input.operationId,
            now,
            providersNow: null,
            hasActiveCorrection: input.hasActiveCorrection,
            verdict,
            snapshot: state === null ? null : snapshotOf(state)
          })
          return decision.ok
            ? { ok: true, dryRun: true, remainingCostMicros: decision.remainingCostMicros }
            : refused(decision.reasons)
        }
      }
    })
  )
}
