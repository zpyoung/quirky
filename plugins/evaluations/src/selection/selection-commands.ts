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
  configurationDigest,
  epochMsSchema,
  isSameActor,
  sha256Schema,
  type DecisionReason
} from '../evidence/evidence-records'
import { ownerActor } from '../evidence/owner-actor'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { EXPERIMENT, openRun } from '../experiments/experiment-run'
import { storedVerdicts } from '../experiments/experiment-results'
import type { EvaluationRecords } from '../records/evaluation-records'
import { openRecords } from '../records/sealed-records'
import { FRONTIER, loadFrontier } from '../search/frontier-store'
import type { EvaluationsDb } from '../store/evaluations-db'
import {
  freezeSelectionRule,
  isSelectionRuleIntact,
  selectionRuleFileSchema,
  selectionTargetSchema,
  type FrozenSelectionRule
} from './selection-rule'
import {
  matchesSelectionRule,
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
  /** The approved default for tasks no single rule matches. Set only by the owner. */
  approvedDefault: selectionTargetSchema.nullable(),
  by: actorSchema,
  at: epochMsSchema
})

type SettingsState = z.infer<typeof settingsStateSchema>

const projectKey = z.string().min(1)

const readInput = z.strictObject({ projectKey, view: z.literal('list') })

const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('add'), uploadId: z.string().min(1).max(64) }),
  z.strictObject({ projectKey, action: z.literal('set-enabled'), isEnabled: z.boolean() }),
  z.strictObject({ projectKey, action: z.literal('set-default'), target: selectionTargetSchema }),
  z.strictObject({
    projectKey,
    action: z.literal('recommend'),
    task: selectionTaskSchema,
    explicitChoiceDigest: sha256Schema.nullable().default(null)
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
    // A rule that can't be read or no longer matches its digest is not skipped: selection
    // fails closed rather than deriving a route from the rules that happen to survive.
    let parsed: { rule: FrozenSelectionRule['rule']; digest: string }
    try {
      parsed = ruleStateSchema.parse(stored.state)
    } catch {
      throw new DatasetProblem('selection_records_damaged')
    }
    if (!isSelectionRuleIntact(parsed)) {
      throw new DatasetProblem('selection_records_damaged')
    }
    return [parsed]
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
    throw new DatasetProblem('selection_records_damaged')
  }
}

function saveSettings(
  records: EvaluationRecords,
  project: string,
  settings: SettingsState,
  now: number
): void {
  const key = { projectKey: project, kind: SELECTION_SETTINGS, stateId: 'settings' }
  records.transaction(() => {
    const existing = records.state(key)
    if (existing !== null) {
      records.saveState(key, existing.revision, { state: settings, isOpen: true, at: now })
    } else {
      records.openState(key, { documentDigest: null, state: settings, at: now })
    }
  })
}

/** Candidate digests withdrawn in any stored frontier of this project. */
function withdrawnCandidateDigests(records: EvaluationRecords, project: string): string[] {
  const keys = [
    ...records.openStates(project, FRONTIER),
    ...records.closedStates(project, FRONTIER)
  ]
  const subjects = new Set<string>()
  for (const key of keys) {
    // A frontier that can't be read is never treated as "no withdrawals": that could
    // recommend exactly the configuration its withdrawal retired. Fail closed instead.
    let loaded: ReturnType<typeof loadFrontier>
    try {
      loaded = loadFrontier(records, key)
    } catch {
      throw new DatasetProblem('frontier_changed_in_store')
    }
    if (loaded === null) {
      throw new DatasetProblem('frontier_changed_in_store')
    }
    for (const event of loaded.record.events) {
      if (event.kind === 'candidate-withdrawn') {
        subjects.add(event.subject)
      }
    }
  }
  return [...subjects]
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
        // Off until the owner explicitly turns it on: no settings record, no recommendations.
        isEnabled: loadSettings(records, project)?.isEnabled ?? false,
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
          const draft = uploads.take(`${project}/${input.uploadId}`, 'invalid_selection_rule')
          const frozen = freezeSelectionRule(draft)
          if (!frozen.ok) {
            return refused(frozen.reasons)
          }
          const { rule, digest } = frozen.frozen
          // The approver in the file must be the person acting now, never a forged actor.
          if (!isSameActor(rule.approver.actor, by)) {
            return refused([
              {
                code: 'selection_approver_not_caller',
                subject: rule.approver.decisionId,
                evidenceIds: []
              }
            ])
          }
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
          const prior = loadSettings(records, project)
          saveSettings(
            records,
            project,
            {
              version: 1,
              isEnabled: input.isEnabled,
              approvedDefault: prior?.approvedDefault ?? null,
              by,
              at: now
            },
            now
          )
          return { ok: true, isEnabled: input.isEnabled }
        }
        case 'set-default': {
          const prior = loadSettings(records, project)
          saveSettings(
            records,
            project,
            {
              version: 1,
              isEnabled: prior?.isEnabled ?? false,
              approvedDefault: input.target,
              by,
              at: now
            },
            now
          )
          return { ok: true }
        }
        case 'recommend': {
          const rules = loadRules(records, project)
          if (rules.length === 0) {
            return refused([{ code: 'selection_no_rule', subject: project, evidenceIds: [] }])
          }
          const settings = loadSettings(records, project)
          const verdicts = allVerdicts(records, project)
          // Every input but the task is derived from stored records, never from the request.
          // Provider *currentness* is not derived from the verdicts: that would present a
          // historical digest as today's observation, matching itself by construction. Mixed
          // provider evidence is still refused outright below; a single historical pin passes
          // `null` (unknown today), and this recommendation applies nothing either way.
          // Withdrawals come from frontier events, the approved default from the one matching
          // rule or the owner's stored default.
          const providerDigests = [
            ...new Set(
              verdicts.flatMap(({ basis }) => (basis.providers === null ? [] : [basis.providers]))
            )
          ].sort()
          if (providerDigests.length > 1) {
            return refused([
              {
                code: 'selection_providers_mixed',
                subject: providerDigests.join(':'),
                evidenceIds: []
              }
            ])
          }
          const providersDigest = null
          const approvedDigests = new Set([
            ...rules.flatMap(({ rule }) => [
              rule.defaultDigest,
              ...rule.targets.map((target) => configurationDigest(target.candidate.configuration))
            ]),
            ...(settings?.approvedDefault
              ? [configurationDigest(settings.approvedDefault.candidate.configuration)]
              : [])
          ])
          if (
            input.explicitChoiceDigest !== null &&
            !approvedDigests.has(input.explicitChoiceDigest)
          ) {
            return refused([
              {
                code: 'selection_candidate_unapproved',
                subject: input.explicitChoiceDigest,
                evidenceIds: []
              }
            ])
          }
          const matched = rules.filter(({ rule }) => matchesSelectionRule(rule, input.task))
          const matchedActive = matched.filter(({ rule }) => now <= rule.approver.expiresAt)
          const approvedDefault =
            matchedActive.length === 1
              ? matchedActive[0].rule.default
              : (settings?.approvedDefault ?? null)
          if (approvedDefault === null) {
            return refused([
              { code: 'selection_no_default', subject: input.task.projectKey, evidenceIds: [] }
            ])
          }
          const recommendation = recommendSelection({
            rules,
            task: input.task,
            verdicts,
            providersDigest,
            withdrawnDigests: withdrawnCandidateDigests(records, project),
            explicitChoiceDigest: input.explicitChoiceDigest,
            approvedDefault,
            isEnabled: settings?.isEnabled ?? false,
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
