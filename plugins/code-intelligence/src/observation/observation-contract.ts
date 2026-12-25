import {
  TRAJECTORY_REFERENCE_LIMIT,
  type Known,
  type TrajectoryCoverage
} from '@quirky/plugin-sdk/trajectory'
import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { relativePath } from '../refresh/index-view'
import { identifier, runBinding, type RunBinding } from './run-binding'

/** Raise this when an export has to carry something new, or when a kept field changes its meaning. */
export const OBSERVATION_VERSION = 1

export const OBSERVATION_LIMITS = {
  exportBytes: 1024 * 1024,
  /** A valid export needs 15 levels. */
  exportDepth: 32,
  /** More than an exporter fits into the largest export. */
  exportSpans: 10_000,
  projectSpans: 20_000,
  projectApprovals: 32,
  approvalExports: 64
}
export type ObservationLimits = typeof OBSERVATION_LIMITS

const DAY_MS = 24 * 60 * 60 * 1000
/** How long an unanswered question, a refusal and the trace of an erased approval stay. */
export const QUESTION_MS = 7 * DAY_MS
export const TOMBSTONE_MS = 30 * DAY_MS
export const keepMs = (days: number): number => days * DAY_MS

const approvalId = digestSchema

/** A file that a test run left behind. */
export const runFile = z.union([
  /** Its text, for example of a CI artifact the caller downloaded. */
  z.strictObject({ text: z.string() }),
  /** One file of the approved workspace. */
  z.strictObject({
    relativePath,
    contentDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
  })
])
export type RunFile = z.output<typeof runFile>

/** The Pipeline attempt a run belongs to, as the caller says. Pipelines isn't asked. */
export const pipelineAttempt = z.strictObject({
  runId: identifier,
  stageId: identifier,
  attempt: z.int().min(1).max(1_000_000)
})
export type PipelineAttempt = z.infer<typeof pipelineAttempt>

export const observationInputs = {
  request_observations: z.strictObject({
    binding: runBinding,
    pipelineAttempt: pipelineAttempt.optional(),
    keepDays: z.int().min(1).max(30).default(7)
  }),
  import_observations: z.strictObject({ approvalId, export: runFile }),
  observation_status: z.strictObject({ approvalId: approvalId.optional() }),
  read_observations: z.strictObject({
    approvalId,
    /** Only these, such as the spans behind one matched step. They fit into one page. */
    ids: z.array(digestSchema).min(1).max(50).optional(),
    limit: z.int().min(1).max(200).default(100),
    cursor: z
      .string()
      .regex(/^\d{1,9}\.[a-f0-9]{32}$/)
      .optional()
  }),
  stop_observations: z.strictObject({ approvalId }),
  erase_observations: z.strictObject({ approvalId: z.union([approvalId, z.literal('all')]) })
}
export type ObservationTool = keyof typeof observationInputs
export type ObservationInput<Tool extends ObservationTool> = z.output<
  (typeof observationInputs)[Tool]
>

const unknown = z.strictObject({ unknown: z.string() })
const known = <T extends z.ZodType>(value: T) => z.union([value, unknown])

/** All that is kept of one span. Every name in it is a digest, so nothing the program wrote stays. */
export const observedSpan = z.strictObject({
  id: digestSchema,
  trace: digestSchema,
  /** `null` is a root. */
  parent: digestSchema.nullable(),
  links: z.array(digestSchema).max(TRAJECTORY_REFERENCE_LIMIT),
  /** The program instance that counted `sequence`. */
  stream: digestSchema,
  sequence: known(z.int().positive()),
  durationMicros: known(z.int().nonnegative()),
  status: z.enum(['ok', 'error', 'unset']),
  operation: digestSchema.nullable(),
  step: digestSchema.nullable(),
  /** The step manifest that the program says its step names come from. */
  manifest: digestSchema.nullable(),
  source: z
    .strictObject({
      file: digestSchema,
      symbol: digestSchema.nullable(),
      position: z
        .strictObject({ line: z.int().positive(), column: z.int().nonnegative() })
        .nullable(),
      /** The source map that leads from `file`, which was built, to what it was built from. */
      map: digestSchema.nullable()
    })
    .nullable(),
  coverage: z.strictObject({
    status: z.enum(['complete', 'partial']),
    missing: z.array(z.string())
  })
})
export type ObservedSpan = z.infer<typeof observedSpan>

export type RefusedReason = 'unsupported_version' | 'malformed_event' | 'revision_conflict'

/** What one delivery did. The names match the receipts of a trajectory consumer. */
export const importReceipt = z.strictObject({
  accepted: z.int(),
  duplicate: z.int(),
  /** Spans of another version of this format. */
  skipped: z.int(),
  rejected: z.int(),
  /** One span that arrived with two contents. The first is kept. */
  conflicts: z.int(),
  /** Spans past a limit. Import the export again once there is room. */
  dropped: z.int(),
  /** Spans that name another run, or none. Nothing about them is kept. */
  foreign: z.int(),
  /** Attributes, span events and status messages that were left out of accepted runs. */
  omitted: z.int()
})
export type ImportReceipt = z.infer<typeof importReceipt>

export type ApprovalState = 'requested' | 'active' | 'stopped' | 'declined' | 'erased'
export type EndedReason = 'requested' | 'expired' | 'workspace_gone'

export type DescribedApproval = {
  approvalId: string
  state: ApprovalState
  /** Null once it was declined or erased. */
  binding: RunBinding | null
  pipelineAttempt: PipelineAttempt | null
  requestedAt: number
  approvedAt: number | null
  /** When everything about it is erased. */
  expiresAt: number
  /** Only for an erased one. `pending` means that its bytes can still be on this host's disk. */
  erased?: { because: EndedReason; deletion: 'pending' | 'done' }
}

export type StreamSummary = {
  stream: string
  held: number
  /** How many spans the program says it made, before sampling. */
  expected: Known<number>
  sampling: Known<number>
  missing: Pick<TrajectoryCoverage['missing'][number], 'from' | 'to'>[]
  omittedMissing: number
}

export type ObservationSummary = {
  held: number
  refused: Record<RefusedReason, number>
  /** Spans whose parent isn't held. */
  missingParents: number
  /** Program instances with at least one held span. */
  streams: StreamSummary[]
  omittedStreams: number
  imports: {
    exportDigest: string
    importedAt: number
    via: 'text' | 'workspace_file'
    caller: string
    receipt: ImportReceipt
  }[]
}

type Versioned = { version: typeof OBSERVATION_VERSION }
export type ObservationRefusal = Versioned & { status: 'unavailable'; reason: string }

export type RequestResult = ObservationRefusal | (Versioned & { status: 'ok' } & DescribedApproval)

export type ImportResult =
  | (Versioned & { status: 'refused'; reason: string })
  | (Versioned & {
      status: 'imported' | 'partial'
      approvalId: string
      exportDigest: string
      receipt: ImportReceipt
    })

export type StatusResult =
  | ObservationRefusal
  | (Versioned & {
      status: 'ok'
      approvals: (DescribedApproval & { summary: ObservationSummary | null })[]
      capacity: { held: number; limit: number }
    })

export type ReadSpan = ObservedSpan & { gaps: ('missing_parent' | 'missing_link')[] }

export type ReadResult =
  | ObservationRefusal
  | (Versioned & { status: 'stale'; reason: 'spans_changed' })
  | (Versioned & {
      status: 'ok'
      approvalId: string
      binding: RunBinding
      provenance: { basis: 'imported'; host: string }
      /** In no meaningful order. Only `sequence` within one `stream` orders spans. */
      spans: ReadSpan[]
      cursor: string | null
    })
