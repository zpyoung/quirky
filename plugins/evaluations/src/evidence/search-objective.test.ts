import { expect, it } from 'vitest'
import { objectiveProblems, searchObjectiveSchema, type SearchObjective } from './search-objective'

const digest = (character: string): string => character.repeat(64)
const revision = (id: string, character: string) => ({ id, revision: 1, digest: digest(character) })

const objective: SearchObjective = searchObjectiveSchema.parse({
  version: 1,
  id: 'objective-1',
  revision: 1,
  proposalId: 'proposal-1',
  author: { kind: 'agent', id: 'analyst' },
  baseline: {
    id: 'baseline',
    configuration: { definition: revision('bug-fix', 'a'), contextPolicy: null },
    parentDigest: digest('b'),
    capabilities: []
  },
  cohort: { projectKey: 'project', taskClass: 'concurrency', risk: 'high' },
  dataset: revision('dataset', 'c'),
  developmentDigest: digest('d'),
  scoring: revision('scoring', 'e'),
  environment: digest('f'),
  targetMetricId: 'recall',
  targetValue: 0.9,
  metrics: [
    {
      id: 'recall',
      unit: 'share',
      direction: 'maximize',
      tolerance: 0.02,
      limit: 0.8,
      category: 'quality',
      range: { min: 0, max: 1 }
    }
  ],
  constraints: ['no-critical-regression'],
  minimumUnits: 10,
  allowedChanges: [{ kind: 'prompt', path: '/stages/id=review/prompt' }],
  protectedPaths: ['/scoring'],
  protectedInputs: { evaluator: digest('1') },
  limits: { costMicros: 1, activeMs: 1, attempts: 1, deadlineAt: 100 },
  stopAfterAttemptsWithoutProgress: 1,
  shortlistLimit: 1
})
const codes = (changes: Partial<SearchObjective>, now = 0) =>
  objectiveProblems({ ...objective, ...changes }, now).map(({ code }) => code)

it('accepts a measurable, bounded objective', () => {
  expect(codes({})).toEqual([])
})

it('refuses contradictions and goals nothing could settle', () => {
  expect(codes({ targetValue: 0.5 })).toEqual(['target_conflicts_with_limit'])
  expect(codes({ targetValue: 1.5 })).toEqual(['target_unreachable'])
  expect(codes({ targetMetricId: 'speed' })).toEqual(['target_metric_unknown'])
  expect(codes({ cohort: { ...objective.cohort, risk: null } })).toEqual(['cohort_unknown'])
  expect(codes({}, 100)).toEqual(['deadline_passed'])
  expect(codes({ protectedPaths: ['/stages/id=review'] })).toEqual(['allowed_change_is_protected'])
  expect(codes({ protectedPaths: ['/stages/*/prompt'] })).toEqual(['allowed_change_is_protected'])
  expect(
    codes({
      metrics: objective.metrics.map((metric) => ({ ...metric, category: 'cost' as const }))
    })
  ).toEqual(['quality_floor_missing'])
})
