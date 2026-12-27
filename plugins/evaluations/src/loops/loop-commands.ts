import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { answer, isEvaluator, openDatasets, type WithProjectDb } from '../dataset/dataset-commands'
import { DatasetProblem } from '../dataset/case-store'
import { epochMsSchema, sha256Schema, tokenSchema } from '../evidence/evidence-records'
import { trialLimitsSchema } from '../experiments/experiment-plan'
import { ownerActor } from '../evidence/owner-actor'
import { issueNamed } from '../outcomes/outcome-commands'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { familyGroupingOf, familyMapOf } from '../proposals/task-families'
import type { EvaluationsDb } from '../store/evaluations-db'
import { judgeLoops } from './loop-outcomes'
import {
  loopConditionsKey,
  loopConditionsOf,
  loopConditionsSchema,
  loopPolicyDigestOf,
  loopRecommendationScope,
  recommendLoopPolicy,
  type LoopConditions
} from './loop-recommendation'
import { buildLoopPolicyCandidate, loopPolicyCandidateDigest } from './loop-policy-candidate'
import { openFolders } from '../experiments/attempt-folders'
import {
  handleLoopPairedAction,
  isGrantedNow,
  outcomeRuleDigest,
  recordedStoreFor
} from './loop-paired-commands'
import { scheduleOf, type LoopOpenFolder } from './loop-paired-run'
import { countLoops, describeLoop, describeLoops, isLoopHistoryComplete } from './loop-report'
import { StoredLoops } from './loop-store'
import { syncLoops } from './loop-sync'

const PANEL_BUDGET_MS = 10_000

const projectKey = z.string().min(1)
const loopId = z.string().min(1).max(128)

/**
 * A policy ID counts only when it names a setup this cohort actually ran, or a
 * stored hypothesis for this exact cohort and setup. Foreign IDs are never acted on.
 */
function isSourcedPolicy(
  db: EvaluationsDb,
  project: string,
  conditions: LoopConditions,
  policyDigest: string,
  loops: StoredLoops
): boolean {
  const scope = loopRecommendationScope(conditions, policyDigest)
  if (
    loops
      .recommendations()
      .some((rec) => loopRecommendationScope(rec.conditions, rec.policyDigest) === scope)
  ) {
    return true
  }
  const judged = judgeLoops(db, project, loops, Date.now())
  const key = loopConditionsKey(conditions)
  return judged.some((loop) => {
    const own = loopConditionsOf(loop)
    return (
      own !== null && loopConditionsKey(own) === key && loopPolicyDigestOf(loop) === policyDigest
    )
  })
}

const readInput = z.discriminatedUnion('view', [
  z.strictObject({
    projectKey,
    view: z.literal('list'),
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({ projectKey, view: z.literal('loop'), loopId })
])
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('read-now') }),
  z.strictObject({
    projectKey,
    action: z.literal('link'),
    loopId,
    /** The issue's key or ID. Null takes the link back. */
    issue: z.string().trim().min(1).max(256).nullable(),
    note: z.string().trim().min(1).max(500)
  }),
  z.strictObject({
    projectKey,
    action: z.literal('recommend-policy'),
    conditions: loopConditionsSchema
  }),
  z.strictObject({
    projectKey,
    action: z.literal('withdraw-policy'),
    policyDigest: sha256Schema,
    conditions: loopConditionsSchema
  }),
  /**
   * Pins one standing hypothesis to its baseline, the newest dataset freeze and one
   * shared limits object, for owner-reviewed offline shadow qualification. Inactive:
   * preparing it runs, spends and adopts nothing.
   */
  z.strictObject({
    projectKey,
    action: z.literal('prepare-loop-candidate'),
    conditions: loopConditionsSchema,
    policyDigest: sha256Schema,
    baselinePolicyDigest: sha256Schema,
    minimumUnits: z.number().int().positive(),
    limits: trialLimitsSchema,
    reviewerDecisionId: tokenSchema,
    approvalExpiresAt: epochMsSchema
  }),
  /** The setup the owner records as their choice. Null takes the record back. */
  z.strictObject({
    projectKey,
    action: z.literal('set-policy-choice'),
    policyDigest: sha256Schema.nullable(),
    conditions: loopConditionsSchema
  })
])

export async function readLoops(context: Context, rawInput: unknown, withProjectDb: WithProjectDb) {
  const input = readInput.parse(rawInput)
  return withProjectDb(input.projectKey, (db) =>
    answer<object>(async () => {
      const loops = new StoredLoops(db, input.projectKey)
      const judged = judgeLoops(db, input.projectKey, loops, Date.now())
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        return countLoops(judged, loops.sync())
      }
      const hasRule = new OutcomeLedger(db, input.projectKey).rules().length > 0
      if (input.view === 'list') {
        const isObserving = loops.isObserving()
        let openFoldersByRun: Record<string, LoopOpenFolder[]> = {}
        try {
          const { store } = await recordedStoreFor(context, db, input.projectKey)
          for (const run of loops.pairedRuns()) {
            const schedule = scheduleOf(run)
            openFoldersByRun[run.runId] = openFolders(store, run.runId).map((folder) => ({
              workspaceId: folder.workspaceId,
              arm: folder.arm,
              caseKey:
                schedule.find((item) => item.operationId === folder.operationId)?.caseKey ?? null,
              path: folder.path
            }))
          }
        } catch {
          openFoldersByRun = {}
        }
        return describeLoops(
          judged,
          {
            sync: loops.sync(),
            isObserving,
            hasRule,
            recommendations: loops.recommendations(),
            candidates: loops.candidates(),
            pairedRuns: loops.pairedRuns(),
            comparisons: loops.comparisons(),
            openFoldersByRun,
            withdrawnScopes: loops.withdrawnScopes(),
            policyChoices: loops.policyChoices(),
            familyOf: familyMapOf(db, input.projectKey),
            familyDigest: familyGroupingOf(db, input.projectKey)?.digest ?? null,
            ruleDigest: outcomeRuleDigest(db, input.projectKey)
          },
          input.offset
        )
      }
      const loop = judged.find((item) => item.loopId === input.loopId)
      if (!loop) {
        throw new DatasetProblem('loop_unknown')
      }
      return describeLoop(loop, { hasRule })
    })
  )
}

export async function changeLoops(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const paired = await handleLoopPairedAction(context, rawInput, withProjectDb)
  if (paired !== null) {
    return paired
  }
  const input = actInput.parse(rawInput)
  if (input.action === 'read-now') {
    return withProjectDb(input.projectKey, async (db) => {
      await syncLoops({
        loops: new StoredLoops(db, input.projectKey),
        history: context.loopHistory,
        projectKey: input.projectKey,
        now: Date.now,
        deadline: Date.now() + PANEL_BUDGET_MS,
        isAsked: true
      })
      return { ok: true }
    })
  }
  const person = ownerActor(context)
  if (input.action === 'withdraw-policy') {
    return withProjectDb(input.projectKey, (db) => {
      const loops = new StoredLoops(db, input.projectKey)
      if (!isSourcedPolicy(db, input.projectKey, input.conditions, input.policyDigest, loops)) {
        return {
          ok: false,
          reasons: [{ code: 'loop_policy_unknown', subject: input.policyDigest }]
        }
      }
      loops.withdrawPolicy(input.policyDigest, input.conditions, person.id, Date.now())
      return { ok: true }
    })
  }
  if (input.action === 'set-policy-choice') {
    return withProjectDb(input.projectKey, (db) => {
      const loops = new StoredLoops(db, input.projectKey)
      if (
        input.policyDigest !== null &&
        !isSourcedPolicy(db, input.projectKey, input.conditions, input.policyDigest, loops)
      ) {
        return {
          ok: false,
          reasons: [{ code: 'loop_policy_unknown', subject: input.policyDigest }]
        }
      }
      loops.setPolicyChoice(input.policyDigest, input.conditions, person.id, Date.now())
      return { ok: true }
    })
  }
  if (input.action === 'prepare-loop-candidate') {
    return withProjectDb(input.projectKey, (db) =>
      answer(async () => {
        const loops = new StoredLoops(db, input.projectKey)
        const scope = loopRecommendationScope(input.conditions, input.policyDigest)
        const recommendation = loops
          .recommendations()
          .find((rec) => loopRecommendationScope(rec.conditions, rec.policyDigest) === scope)
        if (!recommendation) {
          return {
            ok: false,
            reasons: [{ code: 'loop_candidate_hypothesis_unknown', subject: input.policyDigest }]
          }
        }
        if (
          !isSourcedPolicy(
            db,
            input.projectKey,
            input.conditions,
            input.baselinePolicyDigest,
            loops
          )
        ) {
          return {
            ok: false,
            reasons: [
              { code: 'loop_candidate_baseline_unknown', subject: input.baselinePolicyDigest }
            ]
          }
        }
        const datasets = await openDatasets(context, db, input.projectKey).catch(() => null)
        const [latestFreeze] = datasets?.partitions.list() ?? []
        if (!latestFreeze || !datasets) {
          return {
            ok: false,
            reasons: [{ code: 'loop_dataset_unavailable', subject: input.policyDigest }]
          }
        }
        // Validation partition first, in one loop, before any pin is built: a
        // case that cannot be read or whose digest no longer matches refuses
        // the whole pin by name instead of silently shrinking the denominator.
        // Only a trusted, digest-matching case from another cohort is excluded.
        // Every pinned case must carry its own recorded answer checks; check
        // names stay evaluator-private and are never stored or returned.
        const pinnedMembers: typeof latestFreeze.members = []
        for (const member of latestFreeze.members) {
          if (member.partition !== 'validation') {
            continue
          }
          let stored: ReturnType<typeof datasets.cases.get>
          try {
            stored = datasets.cases.get(member.caseKey, member.revision)
          } catch {
            return {
              ok: false,
              reasons: [{ code: 'loop_candidate_no_constraints', subject: member.caseKey }]
            }
          }
          if (stored.digest !== member.digest) {
            return {
              ok: false,
              reasons: [{ code: 'loop_candidate_no_constraints', subject: member.caseKey }]
            }
          }
          if (
            stored.facts.taskClass !== input.conditions.taskClass ||
            stored.facts.risk !== input.conditions.risk
          ) {
            continue
          }
          if (stored.body === null || stored.body.answers.checks.length === 0) {
            return {
              ok: false,
              reasons: [{ code: 'loop_candidate_no_constraints', subject: member.caseKey }]
            }
          }
          pinnedMembers.push(member)
        }
        const freeze = { ...latestFreeze, members: pinnedMembers }
        // Sharing consent is re-asked after the dataset await, before building.
        const grantedNow = await isGrantedNow(context, input.projectKey)
        const judged = judgeLoops(db, input.projectKey, loops, Date.now())
        const [rule] = new OutcomeLedger(db, input.projectKey).rules()
        const ruleDigest = outcomeRuleDigest(db, input.projectKey)
        const result = buildLoopPolicyCandidate({
          projectKey: input.projectKey,
          recommendation,
          baselinePolicyDigest: input.baselinePolicyDigest,
          freeze,
          partition: 'validation',
          scoring:
            rule && ruleDigest
              ? { id: 'outcome-rule', revision: rule.version, digest: ruleDigest }
              : null,
          limits: input.limits,
          minimumUnits: input.minimumUnits,
          author: person,
          reviewer: {
            actor: person,
            decisionId: input.reviewerDecisionId,
            decidedAt: Date.now(),
            expiresAt: input.approvalExpiresAt
          },
          now: Date.now(),
          loops: judged,
          isHistoryComplete:
            grantedNow && isLoopHistoryComplete(judged, loops.sync(), loops.isObserving()),
          familyOf: familyMapOf(db, input.projectKey),
          familyDigest: familyGroupingOf(db, input.projectKey)?.digest ?? null,
          ruleDigest,
          withdrawnScopes: loops.withdrawnScopes(),
          selectedPolicyDigest: loops.policyChoiceDigest(input.conditions)
        })
        if (!result.ok) {
          return {
            ok: false,
            reasons: result.reasons.map(({ code, subject }) => ({ code, subject }))
          }
        }
        loops.saveCandidate(result.candidate, Date.now())
        return {
          ok: true,
          candidate: result.candidate,
          candidateDigest: loopPolicyCandidateDigest(result.candidate)
        }
      })
    )
  }
  if (input.action === 'recommend-policy') {
    // The grant is asked now, not remembered from the last successful read: a
    // project withdrawn just before this request has no current sharing to bound to.
    const isGranted = await context.projects
      .catalog()
      .then(({ approved }) => approved.includes(input.projectKey))
      .catch(() => false)
    return withProjectDb(input.projectKey, (db) =>
      answer(async () => {
        const loops = new StoredLoops(db, input.projectKey)
        const judged = judgeLoops(db, input.projectKey, loops, Date.now())
        const result = recommendLoopPolicy({
          projectKey: input.projectKey,
          loops: judged,
          conditions: input.conditions,
          requestedBy: person,
          isHistoryComplete:
            isGranted && isLoopHistoryComplete(judged, loops.sync(), loops.isObserving()),
          familyOf: familyMapOf(db, input.projectKey),
          familyDigest: familyGroupingOf(db, input.projectKey)?.digest ?? null,
          ruleDigest: outcomeRuleDigest(db, input.projectKey),
          withdrawnScopes: loops.withdrawnScopes(),
          selectedPolicyDigest: loops.policyChoiceDigest(input.conditions),
          now: Date.now()
        })
        if (!result.ok) {
          return {
            ok: false,
            reasons: result.reasons.map(({ code, subject }) => ({ code, subject }))
          }
        }
        loops.saveRecommendation(result.recommendation, Date.now())
        return { ok: true, recommendation: result.recommendation }
      })
    )
  }
  return withProjectDb(input.projectKey, (db) =>
    answer<object>(async () => {
      const at = Date.now()
      const loops = new StoredLoops(db, input.projectKey)
      db.transaction(() => {
        if (!loops.get(input.loopId)) {
          throw new DatasetProblem('loop_unknown')
        }
        const named =
          input.issue === null
            ? { issueKey: null }
            : issueNamed(new OutcomeLedger(db, input.projectKey), input.issue, at)
        if ('problem' in named) {
          throw new DatasetProblem(named.problem, named.detail)
        }
        loops.link(input.loopId, { ...named, by: person.id, at, note: input.note })
      })
      return { ok: true }
    })
  )
}
