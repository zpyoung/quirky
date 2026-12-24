import { z } from 'zod'
import {
  RUN_RECORDS_CONTRACT,
  RUN_RECORDS_CONTRACT_VERSION,
  canonicalJson,
  consistencyProblems,
  digestOf,
  isScored,
  runRecordsExportSchema
} from './run-records-v1.ts'

export const BASELINE_CONTRACT = 'quirky.harness-benchmark.baseline'
/** The major version. There are no minor ones: any change of shape gets a new number. */
export const BASELINE_CONTRACT_VERSION = 1 as const

/** What may differ between two exports of equal baselines. */
export const OBSERVATION_FIELDS = ['observationDigest', 'records[].observation'] as const

const { corpus, run, arms, records } = runRecordsExportSchema.shape
const sha256Hex = records.element.shape.recordDigest
const count = z.number().int().nonnegative()

const contentWithheldBecause = z.enum([
  /** It holds a field that `portable-baseline-fields.ts` does not name. */
  'field-not-portable',
  /** A value looks like a secret, an email address or a path on somebody's machine. */
  'value-not-portable',
  /** A value repeats a line of a hidden check or of the reference answer. */
  'held-out-answer'
])

const withheldArm = arms.element
  .pick({ armId: true, role: true, configurationDigest: true })
  .extend({ withheldBecause: contentWithheldBecause })

const withheldRecord = records.element
  .pick({
    recordId: true,
    armId: true,
    configurationDigest: true,
    taskId: true,
    snapshotDigest: true,
    repetition: true,
    // Kept, because without it nobody could tell whether the attempt belongs in a denominator
    status: true
  })
  .extend({
    withheldBecause: z.enum([...contentWithheldBecause.options, 'configuration-withheld'])
  })

const armCoverage = z.strictObject({
  armId: arms.element.shape.armId,
  configurationDigest: sha256Hex,
  planned: count,
  /** Planned attempts that the benchmark's report scores, withheld ones included. */
  scored: count,
  exported: count,
  withheld: count
})

export const baselineExportSchema = z.strictObject({
  contract: z.literal(BASELINE_CONTRACT),
  version: z.literal(BASELINE_CONTRACT_VERSION),
  source: z.strictObject({
    contract: z.literal(RUN_RECORDS_CONTRACT),
    version: z.literal(RUN_RECORDS_CONTRACT_VERSION)
  }),
  /** Covers everything but the observation fields. Equal baselines have equal digests. */
  baselineDigest: sha256Hex,
  observationDigest: sha256Hex,
  observationFields: z.tuple([z.literal(OBSERVATION_FIELDS[0]), z.literal(OBSERVATION_FIELDS[1])]),
  coverage: z.strictObject({
    state: z.enum(['complete', 'partial']),
    arms: z.array(armCoverage)
  }),
  corpus,
  run,
  arms: z.array(arms.element).max(50),
  records,
  withheld: z.strictObject({
    arms: z.array(withheldArm).max(50),
    records: z.array(withheldRecord).max(10_000)
  })
})

export type BaselineExport = z.infer<typeof baselineExportSchema>
type WithheldRecord = z.infer<typeof withheldRecord>
export type BaselineAttempt = BaselineExport['records'][number] | WithheldRecord
type BaselineContent = Pick<BaselineExport, 'corpus' | 'run' | 'arms' | 'records' | 'withheld'>
export type BaselineCoverage = BaselineExport['coverage']
type ArmCoverage = BaselineCoverage['arms'][number]

export const isWithheld = (attempt: BaselineAttempt): attempt is WithheldRecord =>
  'withheldBecause' in attempt

/** Counts attempts by arm, with the withheld ones, so that nothing leaves a denominator unseen. */
export function coverageOf(attempts: readonly BaselineAttempt[]): BaselineCoverage {
  const counted = new Map<string, ArmCoverage>()
  for (const attempt of attempts) {
    const { armId, configurationDigest } = attempt
    const key = `${armId} ${configurationDigest}`
    const before = counted.get(key)
    counted.set(key, {
      armId,
      configurationDigest,
      planned: (before?.planned ?? 0) + 1,
      scored: (before?.scored ?? 0) + (isScored(attempt) ? 1 : 0),
      exported: (before?.exported ?? 0) + (isWithheld(attempt) ? 0 : 1),
      withheld: (before?.withheld ?? 0) + (isWithheld(attempt) ? 1 : 0)
    })
  }
  return {
    state: attempts.every((attempt) => !isWithheld(attempt)) ? 'complete' : 'partial',
    arms: [...counted].sort(([left], [right]) => (left < right ? -1 : 1)).map(([, arm]) => arm)
  }
}

function digestsOf(baseline: Omit<BaselineExport, 'baselineDigest' | 'observationDigest'>) {
  return {
    baselineDigest: digestOf({
      ...baseline,
      baselineDigest: undefined,
      observationDigest: undefined,
      records: baseline.records.map((record) => ({ ...record, observation: undefined }))
    }),
    observationDigest: digestOf(
      baseline.records.map(({ recordId, observation }) => [recordId, observation])
    )
  }
}

/** Adds the header, the coverage and the digests to content that is ready to leave. */
export function sealBaseline(content: BaselineContent): BaselineExport {
  const unsealed = {
    contract: BASELINE_CONTRACT,
    version: BASELINE_CONTRACT_VERSION,
    source: { contract: RUN_RECORDS_CONTRACT, version: RUN_RECORDS_CONTRACT_VERSION },
    observationFields: [...OBSERVATION_FIELDS],
    coverage: coverageOf([...content.records, ...content.withheld.records]),
    ...content
  } satisfies Omit<BaselineExport, 'baselineDigest' | 'observationDigest'>
  return baselineExportSchema.parse({ ...unsealed, ...digestsOf(unsealed) })
}

function sealProblems(baseline: BaselineExport): string[] {
  const { baselineDigest, observationDigest } = digestsOf(baseline)
  const coverage = coverageOf([...baseline.records, ...baseline.withheld.records])
  const withheldArms = new Set(baseline.withheld.arms.map(({ armId }) => armId))
  return [
    ...(baselineDigest === baseline.baselineDigest
      ? []
      : ['the baseline does not match its digest']),
    ...(observationDigest === baseline.observationDigest
      ? []
      : ['the observations do not match their digest']),
    ...(canonicalJson(coverage) === canonicalJson(baseline.coverage)
      ? []
      : ['the coverage does not match the attempts']),
    ...baseline.records
      .filter(({ armId }) => withheldArms.has(armId))
      .map(({ recordId }) => `record ${recordId} belongs to an arm that is withheld`)
  ]
}

export type BaselineReading =
  | { ok: true; baseline: BaselineExport }
  | { ok: false; problems: string[] }

const header = z.looseObject({ contract: z.literal(BASELINE_CONTRACT), version: z.number() })

/** Reads a baseline offline. Nothing from one that fails may be compared or imported. */
export function readBaselineExport(value: unknown): BaselineReading {
  const found = header.safeParse(value)
  if (!found.success) {
    return { ok: false, problems: ['this is not a harness benchmark baseline'] }
  }
  const { version } = found.data
  if (version !== BASELINE_CONTRACT_VERSION) {
    return { ok: false, problems: [`version ${version} is not supported`] }
  }
  const parsed = baselineExportSchema.safeParse(value)
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    }
  }
  const baseline = parsed.data
  const problems = [...sealProblems(baseline), ...consistencyProblems(baseline, baseline.withheld)]
  return problems.length > 0 ? { ok: false, problems } : { ok: true, baseline }
}
