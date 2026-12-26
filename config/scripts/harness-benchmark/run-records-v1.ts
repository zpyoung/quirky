/// <reference types="node" />
import { createHash } from 'node:crypto'
import { z } from 'zod'

export const RUN_RECORDS_CONTRACT = 'quirky.harness-benchmark.run-records'
export const RUN_RECORDS_CONTRACT_VERSION = 1 as const

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const modelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._/@[\]-]{0,199}$/)
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/)
const commitId = z.string().regex(/^[0-9a-f]{40}$/)
const timestamp = z.iso.datetime()
const count = z.number().int().nonnegative()
const micros = z.string().regex(/^\d{1,18}$/)
const relativePath = z.string().regex(/^(?!.*\.\.)[A-Za-z0-9][\w./-]{0,299}$/)

/** Matches `runCostSchema` in plugins/pipelines/src/contracts/pipelines-exports-v1.ts. */
const runCost = z.strictObject({
  currency: z.literal('USD').nullable(),
  micros: micros.nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})

const allowedTool = z.enum(['read', 'search', 'edit', 'shell'])

const budget = z.strictObject({
  timeoutMs: count,
  maxCostMicros: micros.nullable(),
  maxFollowUps: count
})

const expectedTests = z.strictObject({ public: count, acceptance: count, regression: count })

const exportedTask = z.strictObject({
  taskId: token,
  kind: z.enum([
    'bug-fix',
    'shared-interface-change',
    'long-context',
    'regression',
    'clean-control'
  ]),
  revision: commitId,
  /** Everything a worker finds in its workspace before it starts. */
  snapshotDigest: sha256Hex,
  /** The snapshot, prompt, budget, tools, success conditions and independent checks together. */
  taskDigest: sha256Hex,
  allowedTools: z.array(allowedTool),
  budget,
  mayChange: z.array(relativePath),
  expectedTests,
  dataAccess: z.strictObject({
    workspace: z.literal('read-write'),
    outsideWorkspace: z.literal('none'),
    network: z.literal('model-provider-only'),
    secrets: z.literal('harness-sign-in-only')
  })
})

/** What decides how an arm behaves. `configurationDigest` covers every field here. */
const exportedConfiguration = z.strictObject({
  /** `synthetic` arms exercise the pipeline and say nothing about agent quality. */
  evidence: z.enum(['live', 'synthetic']),
  harness: token,
  adapterVersion: count,
  harnessVersion: token.nullable(),
  engineVersion: token.nullable(),
  binarySha256: sha256Hex.nullable(),
  platform: token,
  extensionSet: z.array(token),
  model: modelName.nullable(),
  effort: token.nullable(),
  tools: z.array(token),
  settings: z.record(token, z.union([z.boolean(), z.number(), token])),
  confinement: z.enum(['sandbox-exec', 'none']),
  costAssumptions: z.strictObject({
    source: z.enum(['harness-reported', 'price-table', 'none']),
    microsPerMillionInput: micros.nullable(),
    microsPerMillionCachedInput: micros.nullable(),
    microsPerMillionOutput: micros.nullable()
  })
})

export const RUN_STATUSES = ['completed', 'failed', 'timed-out', 'canceled', 'unavailable'] as const

export const RUN_REASONS = [
  // unavailable
  'live-disabled',
  'binary-missing',
  'version-unreadable',
  'adapter-missing',
  'model-not-chosen',
  'sign-in-folder-missing',
  'confinement-missing',
  // canceled
  'operator-canceled',
  'cost-ceiling',
  'runner-stopped',
  // timed-out
  'attempt-timeout',
  // failed
  'harness-start-failed',
  'harness-exited',
  'model-error',
  'attempt-budget',
  'hidden-check-exposed',
  'check-error',
  // completed without a verified result
  'acceptance-failed',
  'regression-failed',
  'unexpected-change'
] as const

const checkVerdict = z.strictObject({
  verified: z.boolean(),
  acceptancePassed: count,
  acceptanceExpected: count,
  regressionPassed: count,
  regressionExpected: count,
  unexpectedChanges: count,
  changedFiles: count
})

const tokenUsage = z.strictObject({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count
})

/** Fields that differ between two otherwise identical runs. Leave them out of comparisons. */
const observation = z.strictObject({
  startedAt: timestamp.nullable(),
  elapsedMs: count.nullable()
})

const exportedRecord = z.strictObject({
  recordId: token,
  recordDigest: sha256Hex,
  armId: token,
  configurationDigest: sha256Hex,
  taskId: token,
  snapshotDigest: sha256Hex,
  repetition: z.number().int().positive(),
  status: z.enum(RUN_STATUSES),
  reason: z.enum(RUN_REASONS).nullable(),
  /** The independent check after the first turn, before any follow-up. */
  firstPass: checkVerdict.nullable(),
  /** The independent check of the finished work. */
  final: checkVerdict.nullable(),
  interventions: z.strictObject({
    /** Messages that returned a failed public check, as a person would. */
    followUps: count,
    /** Times the harness stopped to ask a person. Nobody answers during a run. */
    humanRequests: count
  }),
  effectiveBudget: budget,
  modelsServed: z.array(modelName),
  usage: tokenUsage.nullable(),
  cost: runCost,
  observation
})

const exportedArm = z.strictObject({
  armId: token,
  /** Stock Pi-Bolt is the control. Every other arm is compared with it. */
  role: z.enum(['control', 'comparator']),
  configurationDigest: sha256Hex,
  configuration: exportedConfiguration
})

export const runRecordsExportSchema = z.strictObject({
  contract: z.literal(RUN_RECORDS_CONTRACT),
  version: z.literal(RUN_RECORDS_CONTRACT_VERSION),
  corpus: z.strictObject({
    corpusId: token,
    corpusVersion: z.number().int().positive(),
    corpusDigest: sha256Hex,
    tasks: z.array(exportedTask).min(1).max(100)
  }),
  run: z.strictObject({
    runId: token,
    seed: count,
    repetitions: z.number().int().positive(),
    live: z.boolean(),
    maxCostMicros: micros.nullable()
  }),
  arms: z.array(exportedArm).min(1).max(50),
  records: z.array(exportedRecord).max(10_000)
})

export type RunRecordsExport = z.infer<typeof runRecordsExportSchema>
export type RunRecord = z.infer<typeof exportedRecord>
export type RunArm = z.infer<typeof exportedArm>
export type RunConfiguration = z.infer<typeof exportedConfiguration>
export type BenchmarkTask = z.infer<typeof exportedTask>
export type RunCost = z.infer<typeof runCost>

const byKey = ([left]: [string, unknown], [right]: [string, unknown]) => (left < right ? -1 : 1)

/** JSON with sorted keys, so that equal values always have equal digests. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries<unknown>({ ...entry }).sort(byKey))
      : entry
  )
}

export function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

type RecordIdentity = Pick<
  RunRecord,
  'configurationDigest' | 'taskId' | 'snapshotDigest' | 'repetition'
>

/** The same attempt of the same run always gets the same id, so a second import is a duplicate. */
export function recordIdFor(runId: string, identity: RecordIdentity): string {
  const { configurationDigest, taskId, snapshotDigest, repetition } = identity
  const digest = digestOf({ runId, configurationDigest, taskId, snapshotDigest, repetition })
  return `rec_${digest.slice(0, 31)}`
}

/** Covers the whole record except its observation, which may differ between equal runs. */
export function recordDigestFor(record: Omit<RunRecord, 'recordDigest'>): string {
  return digestOf({ ...record, recordDigest: undefined, observation: undefined })
}

function statusProblem({ status, reason, final, firstPass }: RunRecord): string | null {
  if (status === 'completed') {
    if (!final || !firstPass) {
      return 'is completed without an independent check'
    }
    return final.verified === (reason === null) ? null : 'has a reason that contradicts its check'
  }
  if (reason === null) {
    return `is ${status} without a reason`
  }
  return final ? `is ${status} but holds a final check` : null
}

/** An attempt that never got its chance says nothing about its arm, so it is not scored. */
export const isScored = ({ status }: Pick<RunRecord, 'status'>): boolean =>
  status !== 'unavailable' && status !== 'canceled'

/** Attempts and arms that an export names without their content. They still count as planned. */
export type WithheldParts = {
  arms: readonly Omit<RunArm, 'configuration'>[]
  records: readonly (RecordIdentity & Pick<RunRecord, 'recordId' | 'armId'>)[]
}

/** What is wrong with an export whose shape is already valid. */
export function consistencyProblems(
  value: Pick<RunRecordsExport, 'corpus' | 'run' | 'arms' | 'records'>,
  withheld: WithheldParts = { arms: [], records: [] }
): string[] {
  const problems: string[] = []
  const plannedArms = [...value.arms, ...withheld.arms]
  const tasks = new Map(value.corpus.tasks.map((task) => [task.taskId, task]))
  const arms = new Map(plannedArms.map((arm) => [arm.armId, arm]))
  const configurations = new Set(plannedArms.map((arm) => arm.configurationDigest))
  if (tasks.size !== value.corpus.tasks.length) {
    problems.push('corpus lists a task twice')
  }
  if (arms.size !== plannedArms.length || configurations.size !== plannedArms.length) {
    problems.push('two arms share an id or a configuration')
  }
  for (const { armId, configurationDigest, configuration } of value.arms) {
    if (digestOf(configuration) !== configurationDigest) {
      problems.push(`the configuration of ${armId} does not match its digest`)
    }
  }
  const seen = new Set<string>()
  for (const record of [...value.records, ...withheld.records]) {
    const { recordId } = record
    if (seen.has(recordId)) {
      problems.push(`record ${recordId} appears twice`)
    }
    seen.add(recordId)
    if (recordId !== recordIdFor(value.run.runId, record)) {
      problems.push(`record ${recordId} does not match its identity`)
    }
    if (tasks.get(record.taskId)?.snapshotDigest !== record.snapshotDigest) {
      problems.push(`record ${recordId} ran a snapshot its corpus does not list`)
    }
    if (arms.get(record.armId)?.configurationDigest !== record.configurationDigest) {
      problems.push(`record ${recordId} names a configuration its arm does not have`)
    }
    if (record.repetition > value.run.repetitions) {
      problems.push(`record ${recordId} is outside the planned repetitions`)
    }
  }
  const evidenceByArm = new Map(
    value.arms.map(({ armId, configuration }) => [armId, configuration.evidence])
  )
  for (const record of value.records) {
    const { recordId } = record
    if (recordDigestFor(record) !== record.recordDigest) {
      problems.push(`record ${recordId} does not match its digest`)
    }
    // Scripted evidence may be scored in any run; live evidence only in one that was allowed to spend.
    if (isScored(record) && evidenceByArm.get(record.armId) === 'live' && !value.run.live) {
      problems.push(`record ${recordId} is scored as live evidence in a run that was not live`)
    }
    const problem = statusProblem(record)
    if (problem) {
      problems.push(`record ${recordId} ${problem}`)
    }
  }
  const planned = tasks.size * plannedArms.length * value.run.repetitions
  if (seen.size !== planned) {
    problems.push(`${seen.size} records for ${planned} planned attempts`)
  }
  return problems
}

export type RunRecordsReading =
  | { ok: true; export: RunRecordsExport }
  | { ok: false; problems: string[] }

/** Validates an export. Nothing from an export that fails may be scored or imported. */
export function readRunRecordsExport(value: unknown): RunRecordsReading {
  const header = z.looseObject({ contract: z.string(), version: z.number() }).safeParse(value)
  if (!header.success || header.data.contract !== RUN_RECORDS_CONTRACT) {
    return { ok: false, problems: ['this is not a harness benchmark export'] }
  }
  if (header.data.version !== RUN_RECORDS_CONTRACT_VERSION) {
    return { ok: false, problems: [`version ${header.data.version} is not supported`] }
  }
  const parsed = runRecordsExportSchema.safeParse(value)
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    }
  }
  const problems = consistencyProblems(parsed.data)
  return problems.length > 0 ? { ok: false, problems } : { ok: true, export: parsed.data }
}
