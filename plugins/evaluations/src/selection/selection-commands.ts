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
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  epochMsSchema,
  sha256Schema,
  type DecisionReason
} from '../evidence/evidence-records'
import { ownerActor } from '../evidence/owner-actor'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { EXPERIMENT, openRun } from '../experiments/experiment-run'
import { storedVerdicts } from '../experiments/experiment-results'
import type { EvaluationRecords } from '../records/evaluation-records'
import { openRecords } from '../records/sealed-records'
import type { EvaluationsDb } from '../store/evaluations-db'
import {
  freezeSelectionRule,
  isSelectionRuleIntact,
  selectionRuleFileSchema,
  type FrozenSelectionRule
} from './selection-rule'
import {
  recommendationSchema,
  recommendSelection,
  selectionTaskSchema,
  type Recommendation
} from './selection'

export const SELECTION_RULE = 'selection-rule'
export const SELECTION_RECOMMENDATION = 'selection-recommendation'
const SELECTION_SETTINGS = 'selection-settings'

const ruleStateSchema = z.strictObject({
  rule: selectionRuleFileSchema.extend({ defaultDigest: sha256Schema }),
  digest: sha256Schema
})

const settingsStateSchema = z.strictObject({
  version: z.literal(1),
  isEnabled: z.boolean(),
  by: actorSchema,
  at: epochMsSchema
})

type SettingsState = z.infer<typeof settingsStateSchema>

const projectKey = z.string().min(1)

const readInput = z.strictObject({ projectKey, view: z.literal('list') })

const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('add'), uploadId: z.string().min(1).max(64) }),
  z.strictObject({ projectKey, action: z.literal('set-enabled'), isEnabled: z.boolean() }),
  z.strictObject({
    projectKey,
    action: z.literal('recommend'),
    task: selectionTaskSchema,
    providersDigest: sha256Schema.nullable(),
    explicitChoiceDigest: sha256Schema.nullable().default(null),
    withdrawnDigests: z.array(sha256Schema).max(64).default([])
  })
])

async function openedRecords({ secrets }: DatasetContext, db: EvaluationsDb) {
  return openRecords(db, await EvaluatorVault.open(secrets, holdsSealedCases(db)))
}

function loadRules(records: EvaluationRecords, project: string): FrozenSelectionRule[] {
  const rules = records.openStates(project, SELECTION_RULE).flatMap((key) => {
    const stored = records.state(key)
    if (stored === null) {
      return []
    }
    try {
      const parsed = ruleStateSchema.parse(stored.state)
      return isSelectionRuleIntact(parsed) ? [parsed] : []
    } catch {
      return []
    }
  })
  return rules.sort((left, right) => (left.rule.ruleId < right.rule.ruleId ? -1 : 1))
}

function loadSettings(records: EvaluationRecords, project: string): SettingsState | null {
  const stored = records.state({
    projectKey: project,
    kind: SELECTION_SETTINGS,
    stateId: 'settings'
  })
  if (stored === null) {
    return null
  }
  try {
    return settingsStateSchema.parse(stored.state)
  } catch {
    return null
  }
}

function loadRecommendations(records: EvaluationRecords, project: string): Recommendation[] {
  const recommendations = records.openStates(project, SELECTION_RECOMMENDATION).flatMap((key) => {
    const stored = records.state(key)
    if (stored === null) {
      return []
    }
    try {
      return [recommendationSchema.parse(stored.state)]
    } catch {
      return []
    }
  })
  return recommendations.sort((left, right) => right.decidedAt - left.decidedAt)
}

/** Every stored verdict of the project, wherever its experiment keeps it. */
function allVerdicts(records: EvaluationRecords, project: string): EvaluationVerdict[] {
  const keys = [
    ...records.openStates(project, EXPERIMENT),
    ...records.closedStates(project, EXPERIMENT)
  ]
  return keys.flatMap((key) => {
    const run = openRun(records, key)?.run
    return run ? storedVerdicts(records, project, run.frozen.digest) : []
  })
}

const refused = (reasons: readonly DecisionReason[]) => ({
  reasons: reasons.map(({ code, subject }) => ({ code, subject }))
})

export async function readSelection(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = readInput.parse(rawInput)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const records = await openedRecords(context, db)
      const rules = loadRules(records, project)
      const recommendations = loadRecommendations(records, project)
      if (!isEvaluator(context)) {
        return { counts: { rules: rules.length, recommendations: recommendations.length } }
      }
      return {
        isEnabled: loadSettings(records, project)?.isEnabled ?? true,
        rules: rules.map(({ rule, digest }) => ({
          ruleId: rule.ruleId,
          name: rule.name,
          cohort: rule.cohort,
          targetCount: rule.targets.length,
          defaultDigest: rule.defaultDigest,
          digest
        })),
        recommendations: recommendations.slice(0, 10)
      }
    })
  )
}

export async function changeSelection(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  const by = ownerActor(context)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const records = await openedRecords(context, db)
      const now = Date.now()
      switch (input.action) {
        case 'add': {
          const text = String(
            uploads.take(`${project}/${input.uploadId}`, 'invalid_selection_rule')
          )
          let draft: unknown
          try {
            draft = JSON.parse(text)
          } catch {
            throw new DatasetProblem('invalid_selection_rule')
          }
          const frozen = freezeSelectionRule(draft)
          if (!frozen.ok) {
            return refused(frozen.reasons)
          }
          const { rule, digest } = frozen.frozen
          const key = { projectKey: project, kind: SELECTION_RULE, stateId: rule.ruleId }
          return records.transaction(() => {
            const existing = records.state(key)
            if (existing !== null) {
              return existing.documentDigest === digest
                ? { ok: true, ruleId: rule.ruleId }
                : refused([
                    {
                      code: 'selection_rule_changed',
                      subject: rule.ruleId,
                      evidenceIds: []
                    }
                  ])
            }
            records.openState(key, { documentDigest: digest, state: { rule, digest }, at: now })
            return { ok: true, ruleId: rule.ruleId }
          })
        }
        case 'set-enabled': {
          const settings: SettingsState = { version: 1, isEnabled: input.isEnabled, by, at: now }
          const key = { projectKey: project, kind: SELECTION_SETTINGS, stateId: 'settings' }
          records.transaction(() => {
            const existing = records.state(key)
            if (existing !== null) {
              records.saveState(key, existing.revision, { state: settings, isOpen: true, at: now })
            } else {
              records.openState(key, { documentDigest: null, state: settings, at: now })
            }
          })
          return { ok: true, isEnabled: input.isEnabled }
        }
        case 'recommend': {
          const rules = loadRules(records, project)
          const [first] = rules
          if (!first) {
            return refused([{ code: 'selection_no_rule', subject: project, evidenceIds: [] }])
          }
          const recommendation = recommendSelection({
            rules,
            task: input.task,
            verdicts: allVerdicts(records, project),
            providersDigest: input.providersDigest,
            withdrawnDigests: input.withdrawnDigests,
            explicitChoiceDigest: input.explicitChoiceDigest,
            // The project's approved default is the first stored rule's default, in rule order.
            approvedDefault: first.rule.default,
            isEnabled: loadSettings(records, project)?.isEnabled ?? true,
            now
          })
          const digest = canonicalDigest('selection-recommendation', recommendation)
          records.transaction(() => {
            const key = { projectKey: project, kind: SELECTION_RECOMMENDATION, stateId: digest }
            if (records.state(key) === null) {
              records.openState(key, {
                documentDigest: digest,
                state: recommendation,
                at: now
              })
            }
          })
          return { ok: true, recommendation }
        }
      }
    })
  )
}
