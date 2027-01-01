import { expect, it } from 'vitest'
import {
  configurationDigest,
  type CandidateRef,
  type RevisionRef
} from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { freezeSelectionRule, type SelectionRuleFile, type SelectionTarget } from './selection-rule'
import {
  previewSelection,
  recommendSelection,
  type RecommendSelectionInput,
  type SelectionTask
} from './selection'

const sha = (character: string): string => character.repeat(64)
const rev = (id: string, character: string): RevisionRef => ({
  id,
  revision: 1,
  digest: sha(character)
})
const NOW = 5_000

const defaultRef: CandidateRef = {
  id: 'default-1',
  configuration: { definition: rev('default-def', 'a'), contextPolicy: null },
  parentDigest: sha('0'),
  capabilities: ['tools:read', 'tools:search']
}
const defaultDigest = configurationDigest(defaultRef.configuration)
const fastRef: CandidateRef = {
  id: 'fast-1',
  configuration: { definition: rev('fast-def', 'b'), contextPolicy: null },
  parentDigest: defaultDigest,
  capabilities: ['tools:read']
}
const fastDigest = configurationDigest(fastRef.configuration)
const recallRef: CandidateRef = {
  id: 'recall-1',
  configuration: { definition: rev('recall-def', 'c'), contextPolicy: null },
  parentDigest: defaultDigest,
  capabilities: ['tools:read']
}
const recallDigest = configurationDigest(recallRef.configuration)
const rogueRef: CandidateRef = {
  id: 'rogue-1',
  configuration: { definition: rev('rogue-def', 'd'), contextPolicy: null },
  parentDigest: defaultDigest,
  capabilities: ['tools:read']
}
const rogueDigest = configurationDigest(rogueRef.configuration)
const scoring = rev('scoring', 'e')
const providers = sha('f')

const defaultTarget: SelectionTarget = { candidate: defaultRef, scoring, model: 'model-default' }
const fastTarget: SelectionTarget = { candidate: fastRef, scoring, model: 'model-fast' }
const recallTarget: SelectionTarget = { candidate: recallRef, scoring, model: 'model-recall' }

function ruleFile(change: Partial<SelectionRuleFile> = {}): SelectionRuleFile {
  return {
    format: 'quirky.selection-rule',
    version: 1,
    ruleId: 'rule-low',
    name: 'Ordinary bug fixes',
    author: { kind: 'agent', id: 'proposer' },
    cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'low' },
    requiredSignals: [],
    default: defaultTarget,
    targets: [fastTarget, recallTarget],
    eligibility: {
      minimumUnits: 10,
      followUpMs: 1_000,
      expiresAt: NOW + 10_000_000,
      requiredConstraints: ['permissions'],
      floors: [{ metricId: 'recall', minimum: 0.8 }]
    },
    preference: 'lowest-cost',
    qualityMetricId: 'recall',
    approver: {
      actor: { kind: 'user', id: 'owner' },
      decisionId: 'review-1',
      decidedAt: 100,
      expiresAt: NOW + 10_000_000
    },
    ...change
  }
}

function frozenRule(change: Partial<SelectionRuleFile> = {}) {
  const frozen = freezeSelectionRule(ruleFile(change))
  if (!frozen.ok) {
    throw new Error(JSON.stringify(frozen.reasons))
  }
  return frozen.frozen
}

const ordinaryRule = frozenRule()
const highRiskRule = frozenRule({
  ruleId: 'rule-high',
  name: 'High-risk bug fixes',
  cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
  eligibility: {
    minimumUnits: 10,
    followUpMs: 1_000,
    expiresAt: NOW + 10_000_000,
    requiredConstraints: ['permissions'],
    floors: [{ metricId: 'recall', minimum: 0.9 }]
  },
  preference: 'highest-quality'
})

const baseBasis = (risk: string): EvaluationVerdict['basis'] => ({
  cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk },
  dataset: rev('dataset', '8'),
  partition: 'validation',
  scoring,
  environment: sha('7'),
  providers,
  resourceLimits: null
})

const measured = (value: number, unit: string) => ({
  value,
  unit,
  uncertainty: { low: value, high: value },
  samples: 20,
  reason: null,
  evidence: []
})

let sequence = 0
function verdictOf(
  candidateDigest: string,
  [recall, cost, time]: [number, number, number],
  change: Partial<EvaluationVerdict> = {},
  risk = 'low'
): EvaluationVerdict {
  sequence += 1
  return {
    version: 1,
    id: `verdict-${sequence}`,
    experimentId: 'experiment-1',
    planDigest: sha('9'),
    shortlistDigest: null,
    basis: baseBasis(risk),
    nature: 'measured',
    origin: 'launched',
    outcome: 'eligible',
    candidate: {
      configurationDigest: candidateDigest,
      constraints: [{ id: 'permissions', status: 'passed', reason: null }],
      measurements: {
        recall: measured(recall, 'share'),
        cost: measured(cost, 'usd-micros'),
        time: measured(time, 'ms')
      }
    },
    baseline: { configurationDigest: defaultDigest, constraints: [], measurements: {} },
    effects: {},
    coverage: { units: 20, plannedPairs: 20, completePairs: 20, omittedPairs: 0 },
    reasons: [],
    evidenceIds: ['evidence-1'],
    evaluator: { kind: 'plugin', id: 'evaluator-1' },
    startedAt: 100,
    decidedAt: 1_000,
    ...change
  }
}

const taskOf = (change: Partial<SelectionTask> = {}): SelectionTask => ({
  projectKey: 'folder:/work',
  taskClass: 'bug-fix',
  risk: 'low',
  signals: {},
  ...change
})

const inputOf = (change: Partial<RecommendSelectionInput> = {}): RecommendSelectionInput => ({
  rules: [ordinaryRule],
  task: taskOf(),
  verdicts: [],
  providersDigest: providers,
  withdrawnDigests: [],
  withdrawnVerdictIds: [],
  explicitChoiceDigest: null,
  approvedDefault: defaultTarget,
  now: NOW,
  ...change
})

const codesOf = (reasons: readonly { code: string }[]): string[] => reasons.map(({ code }) => code)
const standingOf = (
  rec: ReturnType<typeof recommendSelection>,
  digest: string
): { standing: string; codes: string[] } => {
  const found = rec.alternatives.find((entry) => entry.configurationDigest === digest)
  return { standing: found?.standing ?? 'absent', codes: codesOf(found?.reasons ?? []) }
}

it('refuses self approval, a changed parent, expanded capabilities and duplicated signals', () => {
  const codes = (change: Partial<SelectionRuleFile>) => {
    const frozen = freezeSelectionRule(ruleFile(change))
    return frozen.ok ? [] : codesOf(frozen.reasons)
  }
  expect(
    codes({
      approver: { ...ruleFile().approver, actor: { kind: 'agent', id: 'proposer' } }
    })
  ).toContain('selection_self_approved')
  expect(
    codes({
      targets: [{ ...fastTarget, candidate: { ...fastRef, parentDigest: sha('1') } }]
    })
  ).toContain('selection_parent_changed')
  expect(
    codes({
      targets: [{ ...fastTarget, candidate: { ...fastRef, capabilities: ['tools:write'] } }]
    })
  ).toContain('selection_capability_expanded')
  expect(
    codes({
      requiredSignals: [
        { key: 'area', value: 'docs' },
        { key: 'area', value: 'code' }
      ]
    })
  ).toContain('selection_signal_duplicated')
})

it('recommends the fast approved route for ordinary work, and never the superior unapproved one', () => {
  const rec = recommendSelection(
    inputOf({
      verdicts: [
        verdictOf(fastDigest, [0.85, 100_000, 60_000]),
        verdictOf(recallDigest, [0.97, 900_000, 300_000]),
        verdictOf(rogueDigest, [0.99, 1_000, 1_000])
      ]
    })
  )
  expect(rec).toMatchObject({
    kind: 'target',
    isRecommendationOnly: true,
    configurationDigest: fastDigest,
    model: 'model-fast',
    rollbackDigest: defaultDigest,
    eligibleVerdicts: 1
  })
  expect(standingOf(rec, recallDigest)).toEqual({ standing: 'eligible', codes: [] })
  expect(standingOf(rec, rogueDigest)).toEqual({
    standing: 'excluded',
    codes: ['selection_candidate_unapproved']
  })
})

it('sends high-risk work to the high-recall route, which is the only one past its floor', () => {
  const rec = recommendSelection(
    inputOf({
      rules: [ordinaryRule, highRiskRule],
      task: taskOf({ risk: 'high' }),
      verdicts: [
        verdictOf(fastDigest, [0.85, 100_000, 60_000], {}, 'high'),
        verdictOf(recallDigest, [0.97, 900_000, 300_000], {}, 'high')
      ]
    })
  )
  expect(rec).toMatchObject({ kind: 'target', configurationDigest: recallDigest })
  expect(standingOf(rec, fastDigest)).toEqual({
    standing: 'excluded',
    codes: ['selection_floor_failed']
  })
})

it('keeps scripted and recorded scores ineligible, exactly as live deployment does', () => {
  const rec = recommendSelection(
    inputOf({
      verdicts: [
        verdictOf(fastDigest, [0.85, 100_000, 60_000], { nature: 'simulated' }),
        verdictOf(recallDigest, [0.97, 900_000, 300_000], { origin: 'recorded' })
      ]
    })
  )
  expect(rec.kind).toBe('default')
  expect(rec.configurationDigest).toBe(defaultDigest)
  expect(codesOf(rec.reasons)).toContain('evidence_simulated')
  expect(codesOf(rec.reasons)).toContain('evidence_recorded')
})

it('falls back on thin, undecided, biased and drifted evidence instead of guessing', () => {
  const thin = recommendSelection(
    inputOf({
      verdicts: [
        verdictOf(fastDigest, [0.85, 100_000, 60_000], {
          coverage: { units: 5, plannedPairs: 20, completePairs: 20, omittedPairs: 0 }
        })
      ]
    })
  )
  expect(thin.kind).toBe('default')
  expect(codesOf(thin.reasons)).toContain('sample_below_minimum')
  const undecided = recommendSelection(
    inputOf({
      verdicts: [verdictOf(fastDigest, [0.85, 100_000, 60_000], { decidedAt: NOW - 100 })]
    })
  )
  expect(codesOf(undecided.reasons)).toContain('selection_followup_insufficient')
  const biased = recommendSelection(
    inputOf({
      verdicts: [verdictOf(fastDigest, [0.85, 100_000, 60_000], {}, 'high')]
    })
  )
  expect(codesOf(biased.reasons)).toContain('selection_cohort_mismatch')
  const drifted = recommendSelection(
    inputOf({
      providersDigest: sha('2'),
      verdicts: [verdictOf(fastDigest, [0.85, 100_000, 60_000])]
    })
  )
  expect(codesOf(drifted.reasons)).toContain('selection_provider_drift')
})

it('respects an explicit choice, and pauses when the approved default itself is withdrawn', () => {
  const explicit = recommendSelection(
    inputOf({
      explicitChoiceDigest: recallDigest,
      verdicts: [verdictOf(fastDigest, [0.85, 100_000, 60_000])]
    })
  )
  expect(explicit).toMatchObject({
    kind: 'explicit',
    configurationDigest: recallDigest,
    rollbackDigest: defaultDigest
  })
  const paused = recommendSelection(inputOf({ withdrawnDigests: [defaultDigest] }))
  expect(paused).toMatchObject({ kind: 'paused', configurationDigest: null })
  expect(codesOf(paused.reasons)).toContain('selection_no_safe_route')
})

it('falls back on an unknown task, a conflict, an expired rule, a tampered rule and a disabled selector', () => {
  const fast = [verdictOf(fastDigest, [0.85, 100_000, 60_000])]
  const unknown = recommendSelection(
    inputOf({ task: taskOf({ taskClass: null, risk: null }), verdicts: fast })
  )
  expect(unknown).toMatchObject({ kind: 'default', configurationDigest: defaultDigest })
  expect(codesOf(unknown.reasons)).toContain('selection_no_matching_rule')
  const conflict = recommendSelection(
    inputOf({ rules: [ordinaryRule, frozenRule({ ruleId: 'rule-other' })], verdicts: fast })
  )
  expect(codesOf(conflict.reasons)).toContain('selection_rules_conflict')
  const expired = recommendSelection(
    inputOf({
      rules: [
        frozenRule({
          approver: {
            actor: { kind: 'user', id: 'owner' },
            decisionId: 'review-1',
            decidedAt: 100,
            expiresAt: NOW - 1_000
          }
        })
      ],
      verdicts: fast
    })
  )
  expect(codesOf(expired.reasons)).toContain('selection_rule_expired')
  const tampered = {
    rule: { ...ordinaryRule.rule, name: 'Changed after approval' },
    digest: ordinaryRule.digest
  }
  const changed = recommendSelection(inputOf({ rules: [tampered], verdicts: fast }))
  expect(changed.kind).toBe('default')
  const disabled = recommendSelection(inputOf({ isEnabled: false, verdicts: fast }))
  expect(disabled).toMatchObject({ kind: 'default', configurationDigest: defaultDigest })
  expect(codesOf(disabled.reasons)).toContain('selection_disabled')
})

it('previews historical tasks without applying any of them', () => {
  const verdicts = [
    verdictOf(fastDigest, [0.85, 100_000, 60_000]),
    verdictOf(recallDigest, [0.97, 900_000, 300_000]),
    verdictOf(fastDigest, [0.85, 100_000, 60_000], {}, 'high'),
    verdictOf(recallDigest, [0.97, 900_000, 300_000], {}, 'high')
  ]
  const base = inputOf({ rules: [ordinaryRule, highRiskRule], verdicts })
  const { task: _task, ...rest } = base
  const preview = previewSelection({
    ...rest,
    tasks: [
      taskOf({ taskClass: 'feature', risk: 'low' }),
      taskOf({ risk: 'high' }),
      taskOf({ taskClass: 'feature', risk: 'high' }),
      taskOf({ projectKey: 'folder:/elsewhere', taskClass: null, risk: null })
    ]
  })
  expect(preview.map(({ kind }) => kind)).toEqual(['default', 'target', 'default', 'default'])
  expect(preview[1]).toMatchObject({ configurationDigest: recallDigest })
  expect(preview.every(({ isRecommendationOnly }) => isRecommendationOnly)).toBe(true)
  expect(preview.every(({ rollbackDigest }) => rollbackDigest === defaultDigest)).toBe(true)
})

const withUncertainty = (
  verdict: EvaluationVerdict,
  metricId: string,
  uncertainty: { low: number | null; high: number | null } | null
): EvaluationVerdict => ({
  ...verdict,
  candidate: {
    ...verdict.candidate,
    measurements: {
      ...verdict.candidate.measurements,
      [metricId]: { ...verdict.candidate.measurements[metricId], uncertainty }
    }
  }
})

it('prefers by the conservative bound, not the point value', () => {
  const fastWide = withUncertainty(verdictOf(fastDigest, [0.85, 100_000, 60_000]), 'cost', {
    low: 90_000,
    high: 500_000
  })
  const picked = recommendSelection(
    inputOf({
      verdicts: [fastWide, verdictOf(recallDigest, [0.97, 200_000, 300_000])]
    })
  )
  expect(picked).toMatchObject({ kind: 'target', configurationDigest: recallDigest })
  expect(standingOf(picked, fastDigest)).toMatchObject({ standing: 'eligible' })
})

it('excludes a target whose preference metric has no readable range', () => {
  const fastUnknown = withUncertainty(verdictOf(fastDigest, [0.85, 100_000, 60_000]), 'cost', null)
  const picked = recommendSelection(inputOf({ verdicts: [fastUnknown] }))
  expect(picked).toMatchObject({ kind: 'default', configurationDigest: defaultDigest })
  expect(standingOf(picked, fastDigest).codes).toContain('selection_cost_unknown')
})

it('reads a quality floor on the conservative bound', () => {
  const fastThin = withUncertainty(verdictOf(fastDigest, [0.85, 100_000, 60_000]), 'recall', {
    low: 0.7,
    high: 0.9
  })
  const picked = recommendSelection(inputOf({ verdicts: [fastThin] }))
  expect(picked).toMatchObject({ kind: 'default', configurationDigest: defaultDigest })
  expect(standingOf(picked, fastDigest).codes).toContain('selection_floor_failed')
})

it('falls back when an explicit choice was withdrawn, and pauses when the default was too', () => {
  const fast = [verdictOf(fastDigest, [0.85, 100_000, 60_000])]
  const fallenBack = recommendSelection(
    inputOf({
      explicitChoiceDigest: recallDigest,
      withdrawnDigests: [recallDigest],
      verdicts: fast
    })
  )
  expect(fallenBack).toMatchObject({ kind: 'default', configurationDigest: defaultDigest })
  expect(codesOf(fallenBack.reasons)).toContain('selection_candidate_withdrawn')
  const paused = recommendSelection(
    inputOf({
      explicitChoiceDigest: recallDigest,
      withdrawnDigests: [recallDigest, defaultDigest],
      verdicts: fast
    })
  )
  expect(paused).toMatchObject({ kind: 'paused', configurationDigest: null })
})
