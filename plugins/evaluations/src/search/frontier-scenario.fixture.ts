import type { FrontierEntry, FrontierRules } from './frontier-records'

export const digest = (character: string): string => character.repeat(64)
const revision = (id: string, character: string) => ({ id, revision: 1, digest: digest(character) })
const metric = { tolerance: 0, limit: null, range: null }
export const rules: FrontierRules = {
  version: 1,
  id: 'frontier-1',
  basis: {
    cohort: { projectKey: 'folder:/work/project', taskClass: 'concurrency', risk: 'high' },
    dataset: revision('dataset', '2'),
    partition: 'validation',
    scoring: revision('scoring', '3'),
    environment: digest('4'),
    providers: digest('5'),
    resourceLimits: digest('6')
  },
  nature: 'measured',
  origin: 'launched',
  metrics: [
    {
      ...metric,
      id: 'recall',
      unit: 'share',
      direction: 'maximize',
      category: 'quality',
      range: { min: 0, max: 1 }
    },
    { ...metric, id: 'cost', unit: 'usd-micros', direction: 'minimize', category: 'cost' },
    { ...metric, id: 'time', unit: 'ms', direction: 'minimize', category: 'latency' }
  ],
  constraints: ['permissions'],
  minimumUnits: 30,
  uncertainty: 'supported-only',
  fixedAt: 5
}
export const [A, B, C, D, BASELINE] = ['a', 'b', 'c', 'd', 'e'].map(digest)
type Status = 'passed' | 'failed' | 'unknown'
/** Quality, dollars and minutes of one configuration. */
export const entry = (
  id: string,
  [recall, dollars, minutes]: [number, number | null, number],
  changes: Partial<FrontierEntry> = {},
  { status = 'passed', samples = 40 }: { status?: Status; samples?: number } = {}
): FrontierEntry => {
  const evidenceId = changes.evidenceId ?? `report-${id[0]}`
  const measurement = (value: number | null, unit: string) => ({
    value,
    unit,
    uncertainty: value === null ? null : { low: value, high: value },
    samples,
    reason: null,
    evidence: [{ id: evidenceId, digest: null }]
  })
  return {
    evidenceId,
    evidenceDigest: digest('8'),
    basis: rules.basis,
    nature: 'measured',
    origin: 'launched',
    outcome: 'eligible',
    startedAt: 6,
    decidedAt: 10,
    result: {
      configurationDigest: id,
      constraints: [{ id: 'permissions', status, reason: null }],
      measurements: {
        recall: measurement(recall, 'share'),
        cost: measurement(dollars === null ? null : dollars * 1_000_000, 'usd-micros'),
        time: measurement(minutes * 60_000, 'ms')
      }
    },
    parentDigest: id === BASELINE ? null : BASELINE,
    withdrawn: null,
    ...changes
  }
}
export const baseline = entry(BASELINE, [0.85, 5, 15])
/** The example of the issue: A, B and C are trade-offs, and B beats D. */
export const specExample = [
  entry(A, [0.98, 4.5, 12]),
  entry(B, [0.95, 1.2, 5]),
  entry(C, [0.88, 0.3, 1]),
  entry(D, [0.92, 2, 8]),
  baseline
]
