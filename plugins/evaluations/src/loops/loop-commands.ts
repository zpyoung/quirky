import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { answer, isEvaluator, type WithProjectDb } from '../dataset/dataset-commands'
import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import { sha256Schema } from '../evidence/evidence-records'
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
import { countLoops, describeLoop, describeLoops, isLoopHistoryComplete } from './loop-report'
import { StoredLoops } from './loop-store'
import { syncLoops } from './loop-sync'

const PANEL_BUDGET_MS = 10_000

const projectKey = z.string().min(1)
const loopId = z.string().min(1).max(128)

/** The success rule in force, by digest. Null when the project has none. */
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

function outcomeRuleDigest(db: EvaluationsDb, project: string): string | null {
  const [current] = new OutcomeLedger(db, project).rules()
  return current === undefined ? null : canonicalDigest('outcome-rule', current.rule)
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
        return describeLoops(
          judged,
          {
            sync: loops.sync(),
            isObserving,
            hasRule,
            recommendations: loops.recommendations(),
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
