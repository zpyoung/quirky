import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  candidateRefSchema,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  isSameActor,
  revisionRefSchema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { RISKS, TASK_CLASSES } from '../outcomes/outcome-rule'

const text = (max: number) => z.string().trim().min(1).max(max)
const positive = z.number().int().positive()

/** One approved configuration a route may recommend, with the scoring and model it is known by. */
export const selectionTargetSchema = z.strictObject({
  candidate: candidateRefSchema,
  scoring: revisionRefSchema,
  model: tokenSchema
})

export type SelectionTarget = z.infer<typeof selectionTargetSchema>

/**
 * The file a maintainer approves for one cohort. It names the approved default every fallback
 * and rollback returns to, the approved targets evidence may choose among, and the eligibility
 * limits that evidence has to meet. Approving it changes no live selection: the selector only
 * ever recommends.
 */
export const selectionRuleFileSchema = z.strictObject({
  format: z.literal('quirky.selection-rule'),
  version: z.literal(1),
  ruleId: tokenSchema,
  name: text(200),
  author: actorSchema,
  cohort: z.strictObject({
    projectKey: z.string().min(1).max(512),
    taskClass: z.enum(TASK_CLASSES),
    risk: z.enum(RISKS)
  }),
  /** Pre-run signals a matching task must carry. Only data known before assignment belongs here. */
  requiredSignals: z.array(z.strictObject({ key: tokenSchema, value: text(200) })).max(16),
  /** The approved default for this cohort, and the rollback target for every route it recommends. */
  default: selectionTargetSchema,
  /** The approved targets for this cohort. Nothing outside this list may be recommended. */
  targets: z.array(selectionTargetSchema).min(1).max(8),
  eligibility: z.strictObject({
    minimumUnits: positive,
    /** How long after a verdict a route may first rely on it. */
    followUpMs: positive,
    /** Evidence decided before this instant is stale for this rule. */
    expiresAt: epochMsSchema,
    requiredConstraints: z.array(tokenSchema).max(32),
    /** Mandatory floors on candidate measurements, checked before cost or any preference. */
    floors: z.array(z.strictObject({ metricId: tokenSchema, minimum: z.number() })).max(8)
  }),
  /** The project's deterministic preference among eligible targets, after mandatory thresholds. */
  preference: z.enum(['lowest-cost', 'highest-quality', 'fastest']),
  /** The quality metric the highest-quality preference reads. Required for that preference. */
  qualityMetricId: tokenSchema.nullable(),
  approver: z.strictObject({
    actor: actorSchema,
    decisionId: tokenSchema,
    decidedAt: epochMsSchema,
    expiresAt: epochMsSchema
  })
})

export type SelectionRuleFile = z.infer<typeof selectionRuleFileSchema>

export type SelectionRule = SelectionRuleFile & { defaultDigest: string }

export type FrozenSelectionRule = { rule: SelectionRule; digest: string }

type FreezeResult =
  | { ok: true; frozen: FrozenSelectionRule }
  | { ok: false; reasons: DecisionReason[] }

const when = (isProblem: boolean, code: string, subject: string | null = null): DecisionReason[] =>
  isProblem ? [decisionReason(code, subject)] : []

function ruleProblems(rule: SelectionRuleFile): DecisionReason[] {
  const { author, approver, default: approvedDefault, targets } = rule
  const defaultDigest = configurationDigest(approvedDefault.candidate.configuration)
  const targetDigests = targets.map((target) => configurationDigest(target.candidate.configuration))
  const expanded = targets.flatMap((target) =>
    target.candidate.capabilities
      .filter((capability) => !approvedDefault.candidate.capabilities.includes(capability))
      .map((capability) => decisionReason('selection_capability_expanded', capability))
  )
  const signalKeys = rule.requiredSignals.map(({ key }) => key)
  const floorIds = rule.eligibility.floors.map(({ metricId }) => metricId)
  return [
    ...when(isSameActor(approver.actor, author), 'selection_self_approved', approver.decisionId),
    ...when(
      approver.expiresAt <= approver.decidedAt,
      'selection_approval_expired',
      approver.decisionId
    ),
    ...when(
      new Set(signalKeys).size < signalKeys.length,
      'selection_signal_duplicated',
      rule.ruleId
    ),
    ...when(
      new Set(targetDigests).size < targetDigests.length,
      'selection_target_duplicated',
      rule.ruleId
    ),
    ...when(new Set(floorIds).size < floorIds.length, 'selection_floor_duplicated', rule.ruleId),
    ...when(
      rule.preference === 'highest-quality' && rule.qualityMetricId === null,
      'selection_quality_metric_missing',
      rule.ruleId
    ),
    ...targets.flatMap((target) => {
      const digest = configurationDigest(target.candidate.configuration)
      return [
        ...when(digest === defaultDigest, 'selection_no_change', target.candidate.id),
        ...when(
          target.candidate.parentDigest !== defaultDigest,
          'selection_parent_changed',
          target.candidate.id
        )
      ]
    }),
    ...expanded
  ]
}

/** Freezes a selection rule. Freezing approves nothing live: it only pins what may be recommended. */
export function freezeSelectionRule(draft: unknown): FreezeResult {
  const parsed = selectionRuleFileSchema.safeParse(draft)
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map(({ path }) => path.join('.')))]
    return {
      ok: false,
      reasons: paths.map((path) => decisionReason('plan_malformed', path))
    }
  }
  const reasons = ruleProblems(parsed.data)
  if (reasons.length > 0) {
    return { ok: false, reasons }
  }
  const rule: SelectionRule = {
    ...parsed.data,
    defaultDigest: configurationDigest(parsed.data.default.candidate.configuration)
  }
  return { ok: true, frozen: { rule, digest: canonicalDigest('selection-rule', rule) } }
}

/** A rule that no longer matches its digest is a different rule and recommends nothing. */
export function reopenSelectionRule(
  rule: unknown,
  digest: string
): Extract<FreezeResult, { ok: true }> | { ok: false; reasons: DecisionReason[] } {
  const result = freezeSelectionRule(rule)
  return result.ok && result.frozen.digest !== digest
    ? {
        ok: false,
        reasons: [decisionReason('selection_rule_changed', result.frozen.rule.ruleId)]
      }
    : result
}

/** True when a frozen rule still matches the digest it was frozen with. */
export function isSelectionRuleIntact(frozen: FrozenSelectionRule): boolean {
  return canonicalDigest('selection-rule', frozen.rule) === frozen.digest
}
