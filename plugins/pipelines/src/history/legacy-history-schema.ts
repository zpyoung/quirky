import { z } from 'zod'

/**
 * Schema for the old native pipeline history (pipeline-history.ts at ff84ae00946), plus the
 * offline export envelope that replaces the raw SQLite file. The plugin never opens, scans,
 * or executes anything from a legacy database: a standalone exporter turns the old `streams`
 * table into JSON parts, and only an explicit, confirmed import of a part is accepted here.
 */

export const LEGACY_EXPORT_FORMAT = 'quirky-pipelines-legacy-history' as const
export const LEGACY_EXPORT_VERSION = 1 as const
/** File name of the legacy store under the old profile's `history/` directory. */
export const LEGACY_HISTORY_DB_FILENAME = 'pipelines.sqlite'

/**
 * Transfer bounds. The panel bridge caps one message at 64 KiB
 * (PANEL_MESSAGE_MAX_BYTES) and admits 30 per 10 s, so one import call carries
 * at most one 32 KiB part file, well under the cap after envelope keys.
 */
export const LEGACY_IMPORT_CHUNK_BYTES = 32 * 1024
/** Server-side per-call ceiling; anything larger is refused before parsing. */
export const MAX_LEGACY_EXPORT_BYTES = 48 * 1024
export const MAX_LEGACY_LEDGERS = 200
export const MAX_RUNS_PER_LEDGER = 50
export const MAX_STAGES_PER_RUN = 100
export const MAX_SESSIONS_PER_STAGE = 50
export const MAX_CHECKS_PER_STAGE = 50
export const MAX_DECISIONS_PER_STAGE = 50
export const MAX_USAGE_PER_SESSION = 100
/** Total distinct legacy streams (host + workstream) one project may hold. */
export const MAX_STREAMS_PER_PROJECT = 1000
/** Panel transfer: list pages and detail stage pages stay inside the 64 KiB reply cap. */
export const LEGACY_PAGE_DEFAULT = 10
export const LEGACY_PAGE_MAX = 25
export const LEGACY_DETAIL_STAGES_DEFAULT = 3
export const LEGACY_DETAIL_STAGES_MAX = 10

const count = z.number().int().nonnegative()
const id = z.string().min(1).max(256)
/** Tighter than the legacy store's bare max(64): a time must actually parse. */
const time = z
  .string()
  .max(64)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'invalid_time')
const nullableTime = time.nullable()

export const legacyCostSchema = z.strictObject({
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  micros: z.string().regex(/^\d+$/).nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})
export type LegacyCost = z.infer<typeof legacyCostSchema>

export const legacyUsageSchema = z.strictObject({
  sampleId: id,
  revision: count,
  capturedAt: count,
  micros: count,
  currency: z.string().regex(/^[A-Z]{3}$/),
  quality: z.enum(['reported', 'estimated'])
})
export type LegacyUsage = z.infer<typeof legacyUsageSchema>

export const legacySessionSchema = z.strictObject({
  attempt: count.nullable(),
  sessionId: id,
  memberId: id.nullable(),
  role: z.enum(['work', 'check', 'fix']),
  round: count.nullable(),
  agent: id,
  model: id.nullable(),
  startedAt: time,
  endedAt: nullableTime,
  outcome: z.enum(['pass', 'fail', 'ended', 'active']),
  usage: z.array(legacyUsageSchema).max(MAX_USAGE_PER_SESSION)
})
export type LegacySession = z.infer<typeof legacySessionSchema>

export const legacyDecisionSchema = z.strictObject({
  id,
  kind: id,
  state: id,
  at: time,
  by: z.enum(['user', 'liaison']).nullable(),
  optionId: id.nullable(),
  round: count.nullable()
})
export type LegacyDecision = z.infer<typeof legacyDecisionSchema>

export const legacyCheckSchema = z.strictObject({
  memberId: id,
  outcome: id,
  diagnostic: z.string().max(1024),
  attempt: count,
  round: count,
  at: time
})
export type LegacyCheck = z.infer<typeof legacyCheckSchema>

export const legacyStageSchema = z.strictObject({
  stageId: id,
  status: id,
  attempts: count,
  round: count,
  openedAt: nullableTime,
  finishedAt: nullableTime,
  sessions: z.array(legacySessionSchema).max(MAX_SESSIONS_PER_STAGE),
  decisions: z.array(legacyDecisionSchema).max(MAX_DECISIONS_PER_STAGE),
  checks: z.array(legacyCheckSchema).max(MAX_CHECKS_PER_STAGE)
})
export type LegacyStage = z.infer<typeof legacyStageSchema>

export const legacyRunSchema = z.strictObject({
  definition: z.strictObject({
    kind: z.literal('snapshot'),
    id: z.string().regex(/^[a-f0-9]{64}$/)
  }),
  revision: count,
  finishedAt: nullableTime,
  archivedAt: nullableTime,
  coverage: z.enum(['complete', 'partial']),
  runId: id,
  workstreamId: id,
  status: z.enum(['running', 'completed', 'stopped']),
  startedAt: time,
  updatedAt: time,
  stages: z.array(legacyStageSchema).max(MAX_STAGES_PER_RUN)
})
export type LegacyRun = z.infer<typeof legacyRunSchema>

/** One legacy `streams` row body: the ledger for one (host, project, workstream). */
export const legacyLedgerSchema = z.strictObject({
  version: z.literal(1),
  ownerHostId: z.string().min(1).max(256),
  projectId: z.string().min(1).max(256),
  workstreamId: z.string().min(1).max(256),
  sequence: count,
  runs: z.array(legacyRunSchema).max(MAX_RUNS_PER_LEDGER)
})
export type LegacyLedger = z.infer<typeof legacyLedgerSchema>

/**
 * One export part. `ledgers` stays unknown here so a single malformed ledger is
 * quarantined by the importer instead of rejecting the whole part.
 */
export const legacyExportEnvelopeSchema = z.strictObject({
  format: z.literal(LEGACY_EXPORT_FORMAT),
  version: z.literal(LEGACY_EXPORT_VERSION),
  exportedAt: time,
  source: z.strictObject({
    kind: z.literal('legacy-sqlite'),
    fileName: z.string().max(256).optional()
  }),
  part: z
    .strictObject({
      index: z.number().int().positive(),
      total: z.number().int().positive(),
      id: z.string().regex(/^[a-f0-9]{64}$/)
    })
    .optional(),
  ledgers: z.array(z.unknown()).max(MAX_LEGACY_LEDGERS)
})
export type LegacyExportEnvelope = z.infer<typeof legacyExportEnvelopeSchema>
export type LegacyExportPart = NonNullable<LegacyExportEnvelope['part']>
