import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type Actor
} from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { refuse, type Result } from './deployment-change'
import { ruleProblems, selectionRuleSchema, type SelectionRule } from './selection-rules'

const RULE = 'selection-rule'

const ruleStateSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  /** Every text the rule had, which stays in the documents. A null digest is a withdrawal. */
  changes: z
    .array(
      z.strictObject({
        revision: z.number().int().positive(),
        digest: sha256Schema.nullable(),
        actor: actorSchema,
        at: epochMsSchema
      })
    )
    .min(1)
})

type RuleChange = z.infer<typeof ruleStateSchema>['changes'][number]

const ruleKey = (projectKey: string, stateId: string): StateKey => ({
  projectKey,
  kind: RULE,
  stateId
})

function readRule(
  records: EvaluationRecords,
  key: StateKey
): { revision: number; changes: RuleChange[]; last: RuleChange } | null {
  const stored = records.state(key)
  const changes = stored ? ruleStateSchema.parse(stored.state).changes : []
  const last = changes.at(-1)
  return stored && last ? { revision: stored.revision, changes, last } : null
}

function saveChange(records: EvaluationRecords, key: StateKey, change: RuleChange): void {
  const stored = readRule(records, key)
  const { at } = change
  const state = { version: 1, id: key.stateId, changes: [...(stored?.changes ?? []), change] }
  if (stored === null) {
    records.openState(key, { documentDigest: null, state, at })
  } else {
    records.saveState(key, stored.revision, { state, isOpen: change.digest !== null, at })
  }
}

/**
 * Takes only the next revision of a rule, so of two people who edit the same one the second is
 * refused. No text is ever changed under its revision.
 */
export function saveRule(
  records: EvaluationRecords,
  projectKey: string,
  draft: unknown,
  actor: Actor,
  now: number
): Result {
  if (actor.kind !== 'user') {
    return refuse('owner_is_not_a_user', actor.id)
  }
  const parsed = selectionRuleSchema.safeParse(draft)
  if (!parsed.success) {
    return refuse('rule_malformed')
  }
  const rule = parsed.data
  const { id, revision } = rule
  const problems = ruleProblems(rule)
  if (problems.length > 0) {
    return { ok: false, reasons: problems }
  }
  if (rule.projectKey !== projectKey) {
    return refuse('rule_other_project', id)
  }
  const digest = canonicalDigest(RULE, rule)
  const key = ruleKey(projectKey, id)
  return records.transaction((): Result => {
    const last = readRule(records, key)?.last
    if (last?.digest === digest) {
      return { ok: true, replayed: true, reasons: [] }
    }
    if (revision !== (last?.revision ?? 0) + 1) {
      return refuse('state_changed', id)
    }
    records.putDocument(projectKey, RULE, digest, rule, now)
    saveChange(records, key, { revision, digest, actor, at: now })
    return { ok: true, reasons: [] }
  })
}

/** Only a new revision brings the rule back. */
export function withdrawRule(
  records: EvaluationRecords,
  projectKey: string,
  { id, revision }: Pick<SelectionRule, 'id' | 'revision'>,
  actor: Actor,
  now: number
): Result {
  if (actor.kind !== 'user') {
    return refuse('owner_is_not_a_user', actor.id)
  }
  const key = ruleKey(projectKey, id)
  return records.transaction((): Result => {
    const last = readRule(records, key)?.last
    if (!last || last.revision !== revision) {
      return refuse(last ? 'state_changed' : 'rule_unknown', id)
    }
    if (last.digest === null) {
      return { ok: true, replayed: true, reasons: [] }
    }
    saveChange(records, key, { revision, digest: null, actor, at: now })
    return { ok: true, reasons: [] }
  })
}

/** The current text of every rule that wasn't withdrawn. */
export function projectRules(
  records: EvaluationRecords,
  projectKey: string
): { rules: SelectionRule[]; digests: string[] } {
  const digests = records.openStates(projectKey, RULE).flatMap((key) => {
    const digest = readRule(records, key)?.last.digest
    return digest ? [digest] : []
  })
  return {
    digests,
    rules: digests.map((digest) =>
      selectionRuleSchema.parse(records.document(projectKey, RULE, digest))
    )
  }
}
