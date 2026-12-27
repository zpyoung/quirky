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
import { readHostOptOut, recordDryRunAdmission, writeHostOptOut } from './deployment-admission'
import { observeCurrentProviders } from './deployment-observation'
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
  // Durable off (FAB-81): persists the stopped phase through the store. When the store is
  // unreachable the command blocks at once and reports persistence as unconfirmed; no
  // admission can proceed meanwhile, because the execution owner reads the same store.
  z.strictObject({ projectKey, action: z.literal('kill-switch'), deploymentId }),
  z.strictObject({
    projectKey,
    action: z.literal('dry-run-admit'),
    deploymentId,
    unitId: tokenSchema,
    operationId: tokenSchema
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

type GateContext = DatasetContext & {
  profile?: { directory(): Promise<{ path: string }> }
}

/** The profile directory hosting the opt-out markers, or null when it cannot be proved. */
async function gateDirectory(context: GateContext): Promise<string | null> {
  const profile = context.profile
  if (!profile || typeof profile.directory !== 'function') {
    return null
  }
  try {
    return (await profile.directory()).path
  } catch {
    return null
  }
}

/**
 * The opt-out observation for one deployment, read at decision time: true when its
 * marker stands, false only when the marker is verifiably absent, null when the gate
 * cannot be trusted. Callers re-read after awaited work (opening records) and before
 * deciding, so a kill landing during the call is never missed.
 */
async function currentOptOut(
  directory: string | null,
  project: string,
  deploymentId: string
): Promise<boolean | null> {
  if (directory === null) {
    return null
  }
  return readHostOptOut(directory, project, deploymentId)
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
    // Scope first: only an owner of this approved project may land a marker for it.
    const projectKeys = context.invocation?.projectKeys
    if (!projectKeys?.includes(project)) {
      return {
        ok: false,
        persistenceUnconfirmed: true,
        hostOptOutPersisted: false,
        reasons: [{ code: 'scope_denied', subject: project }]
      }
    }
    // The durable host opt-out lands first, atomically, beside the database: it holds
    // across database loss, reconnect and process restarts even before the stopped phase
    // can be persisted. Only then is the store asked to catch up. A failed gate write is
    // never reported as success, and an unconfirmed database phase stays exposed.
    const directory = await gateDirectory(context)
    const persisted =
      directory !== null &&
      (await writeHostOptOut(directory, project, input.deploymentId, by.id, Date.now()))
    if (!persisted) {
      return {
        ok: false,
        persistenceUnconfirmed: true,
        hostOptOutPersisted: false,
        reasons: [{ code: 'deployment_disabled', subject: input.deploymentId }]
      }
    }
    try {
      return await withProjectDb(project, (db) =>
        answer<object>(async () => {
          const records = await openedRecords(context, db)
          const done = stopDeployment(
            records,
            deploymentKey(project, input.deploymentId),
            by,
            Date.now()
          )
          return done.ok
            ? { ok: true, hostOptOutPersisted: true, persistenceUnconfirmed: false }
            : {
                ...refused(done.reasons),
                hostOptOutPersisted: true,
                persistenceUnconfirmed: false
              }
        })
      )
    } catch {
      return { ok: true, hostOptOutPersisted: true, persistenceUnconfirmed: true }
    }
  }
  const needsGate =
    input.action === 'qualify' ||
    input.action === 'approve-live' ||
    input.action === 'assign' ||
    input.action === 'dry-run-admit'
  const directory = needsGate ? await gateDirectory(context) : null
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
          if ((await currentOptOut(directory, project, input.deploymentId)) !== false) {
            return refused([
              {
                code: 'deployment_disabled',
                subject: input.deploymentId,
                evidenceIds: []
              }
            ])
          }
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
            now,
            await currentOptOut(directory, project, input.deploymentId)
          )
          return done.ok ? { ok: true } : refused(done.reasons)
        }
        case 'assign': {
          // This command path pins no live units: pinning from the panel would strand the
          // pending allowance on work nobody dispatched, and no observation minted here could
          // attest current provider identity anyway. New live assignments are unavailable
          // here (no mutation, no provider call); only the store-level execution owner may
          // pin them, with a bound observation rechecked against durable records inside the
          // admission transaction. Replays of an already pinned unit and non-acting shadow
          // assignments keep working. Any providersDigest in the request is ignored.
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
            null,
            await currentOptOut(directory, project, input.deploymentId)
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
          // Dry run only, labeled as such: enables nothing, assigns nothing, spends nothing.
          // This is the one panel caller that mints: the bound observation is derived from
          // the qualifying verdict's measured binding on file plus a host guarantee probe
          // read now (`sessions.accessSupport`), and admission rechecks it against durable
          // records atomically. Minting failure passes no observation, and active-correction
          // state stays unknown here, so a live unit still fails closed on this path.
          const key = deploymentKey(project, input.deploymentId)
          const state = loadDeployment(records, key)?.state ?? null
          const verdict = state?.qualified
            ? findVerdict(records, project, state.qualified.verdictId)
            : null
          const minted =
            verdict === null
              ? null
              : await observeCurrentProviders({
                  records,
                  projectKey: project,
                  verdict,
                  probe: (probeInput) => context.sessions.accessSupport(probeInput),
                  contracts: context.contracts,
                  now
                })
          const decision = recordDryRunAdmission(records, key, {
            unitId: input.unitId,
            operationId: input.operationId,
            now,
            observation: minted?.ok ? minted.observation : null,
            hasActiveCorrection: null,
            hostOptedOut: await currentOptOut(directory, project, input.deploymentId),
            verdict
          })
          return decision.ok
            ? { ok: true, dryRun: true, remainingCostMicros: decision.remainingCostMicros }
            : refused(decision.reasons)
        }
      }
    })
  )
}
