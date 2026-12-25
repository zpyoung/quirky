import { z } from 'zod'
import { digestSchema } from '../content-digest'
import type { SourceRange } from '../extraction/module-facts'
import { flowInput } from '../flow/flow-contract'
import { identifier } from '../observation/run-binding'
import { indexView, relativePath } from '../refresh/index-view'

/** Raise this when a digest in the evidence is made another way, `functionDigest` included. */
export const EVIDENCE_VERSION = 1

export const MAPPING_LIMITS = {
  alternatives: 5,
  /** Calls of one function whose targets are kept one by one. */
  calls: 64,
  projectMappings: 2000,
  decidedVersions: 20,
  events: 100,
  words: 1000,
  /** Obligations, links or objectives on one page. */
  page: 25,
  /** As many as the checks of one failure can cite. */
  citations: 128,
  /** Links listed beside one obligation. */
  shownLinks: 20
} as const

const text = z.string()
const symbol = z.string().min(1).max(1024)
const objectiveId = z.string().min(1).max(200)
const requirementId = z.string().min(1).max(32)
const scenarioId = z.string().min(1).max(80)
const words = z.string().min(1).max(MAPPING_LIMITS.words).regex(/\S/)
const title = z.string().min(1).max(400)
const line = z.int().min(1).max(100_000_000)
const count = z.int().nonnegative()
const citedRange = z.tuple([count, count, count, count])

const targetInput = z.union([
  z.strictObject({ kind: z.literal('step'), start: flowInput.shape.start, stepId: digestSchema }),
  z.strictObject({
    kind: z.literal('range'),
    path: relativePath,
    lines: z
      .strictObject({ start: line, end: line })
      .refine(({ start, end }) => end >= start, 'The last line comes before the first')
  }),
  /** One function by its name, which lines can't tell from another on the same line. */
  z.strictObject({ kind: z.literal('range'), path: relativePath, symbol }),
  z.strictObject({ kind: z.literal('test'), path: relativePath, symbol }),
  z.strictObject({
    kind: z.literal('test'),
    path: relativePath,
    /** Titles of the suites around the case, outermost first. */
    suites: z.array(title).max(12).default([]),
    title
  }),
  z.strictObject({
    kind: z.literal('missing'),
    near: z.strictObject({ path: relativePath, symbol }).optional()
  })
])

const obligation = {
  objectiveId,
  requirementId,
  /** Null for the part of a requirement that no complete scenario covers. */
  scenarioId: scenarioId.nullable()
}

/** What recorded runs are held against. Only a person can say that the scenario means it. */
export const runRule = z.strictObject({
  /** Each operation completes at most once in the linked function. */
  rule: z.literal('once'),
  /** `deployment.environment.name` of the runs this may be held against. */
  environments: z.array(identifier).min(1).max(5),
  /** Step manifest in the workspace. Used only when a run recorded its digest. */
  steps: relativePath.optional()
})

export const proposalInput = z.strictObject({
  workspaceId: indexView.workspaceId,
  generationId: digestSchema,
  ...obligation,
  approvalRevision: z.int().min(1),
  /** Alternatives for one place. Two places that both matter are two links. */
  targets: z
    .array(targetInput)
    .min(1)
    .max(MAPPING_LIMITS.alternatives)
    .refine(
      ([first, ...others]) =>
        others.every(({ kind }) => kind === first?.kind && kind !== 'missing'),
      'Alternatives have one kind, and a gap has none'
    ),
  rationale: words,
  confidence: z.enum(['low', 'medium', 'high']),
  /** The gap that this link closes once a person confirms it. */
  replaces: digestSchema.optional(),
  /** Needs one function without a twin, and a scenario. */
  expects: runRule.optional()
})

/** Everything approved for one objective, or one requirement or scenario of it. */
export const obligationQuestion = z.strictObject({
  objectiveId,
  requirementId: requirementId.optional(),
  scenarioId: scenarioId.optional()
})

export const traceInput = z.strictObject({
  workspaceId: indexView.workspaceId,
  /** Another index of this workspace than the one of its saved files. */
  generationId: digestSchema.optional(),
  /** Leave it out to list the objectives. */
  of: z
    .union([
      obligationQuestion,
      z.strictObject({ linkId: digestSchema }),
      z.strictObject({
        path: relativePath,
        symbol: symbol.optional(),
        /**
         * Asks about a change instead of a place, so a function around it counts too. These are the
         * other places it can stand for, such as the one a function had before.
         */
        was: z
          .array(z.strictObject({ path: relativePath, symbol: symbol.optional() }))
          .max(8)
          .optional(),
        /** The function itself came, went or moved, with everything written inside it. */
        whole: z.boolean().optional()
      }),
      z.strictObject({ start: flowInput.shape.start, stepId: digestSchema }),
      /** Lines as another answer about the same index cited them, such as those of one check. */
      z.strictObject({
        citations: z
          .array(z.strictObject({ path: relativePath, range: citedRange }))
          .min(1)
          .max(MAPPING_LIMITS.citations)
      })
    ])
    .optional(),
  cursor: z
    .string()
    .regex(/^(?:r[1-9]\d{0,14}\.)?[a-f0-9]{32}\.[a-f0-9]{32}$/)
    .optional()
})

export const decisionInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('confirm'),
    mappingId: digestSchema,
    revision: z.int().min(1),
    generationId: digestSchema,
    /** The position of one alternative. */
    choice: z
      .int()
      .min(0)
      .max(MAPPING_LIMITS.alternatives - 1)
      .optional()
  }),
  z.strictObject({
    action: z.literal('reject'),
    mappingId: digestSchema,
    revision: z.int().min(1),
    reason: words.optional()
  })
])

/** Where a call or a step leads: code of this index, or a name outside it. */
const reached = z.union([
  z.strictObject({ path: text, symbol: text, code: text.nullable() }),
  z.strictObject({ name: text })
])

const functionEvidence = z.strictObject({
  path: text,
  symbol: text,
  /** Digest of the whole file. */
  content: text,
  code: text,
  /** How many parts the function has. Few parts can be equal by chance. */
  parts: count,
  /** Another function had the same code when this was stored. */
  twin: z.boolean()
})

const alternative = z.discriminatedUnion('is', [
  z.strictObject({
    is: z.literal('function'),
    at: functionEvidence,
    /** Where its calls lead, each with its position among them. */
    calls: z.array(z.strictObject({ call: count, to: reached })).max(MAPPING_LIMITS.calls),
    /** One digest for the targets there was no room for. */
    others: digestSchema.nullable()
  }),
  z.strictObject({
    is: z.literal('call'),
    at: functionEvidence,
    call: count,
    to: reached
  }),
  z.strictObject({
    is: z.literal('test'),
    at: functionEvidence,
    /** Digests of the titles as written. Null for a computed one. */
    suites: z.array(digestSchema.nullable()),
    title: digestSchema.nullable()
  }),
  z.strictObject({ is: z.literal('nowhere') })
])

export const mappingKind = z.enum(['step', 'range', 'test', 'missing'])
export const storedTargets = z.strictObject({
  kind: mappingKind,
  alternatives: z.array(alternative).min(1).max(MAPPING_LIMITS.alternatives)
})

export type RunRule = z.output<typeof runRule>
export type TargetInput = z.output<typeof targetInput>
export type ProposalInput = z.output<typeof proposalInput>
export type ObligationQuestion = z.output<typeof obligationQuestion>
export type TraceInput = z.output<typeof traceInput>
export type DecisionInput = z.output<typeof decisionInput>
export type MappingKind = z.infer<typeof mappingKind>
export type StoredTargets = z.infer<typeof storedTargets>
export type Alternative = z.infer<typeof alternative>
export type FunctionEvidence = z.infer<typeof functionEvidence>
export type Reached = z.infer<typeof reached>
export type Proposer = 'agent' | 'desktop' | 'paired-device'

export type StaleReason =
  | 'scenario_changed'
  | 'scenario_gone'
  | 'requirement_changed'
  | 'requirement_retired'
  | 'code_changed'
  | 'code_gone'
  | 'step_gone'
  | 'test_changed'
export type UnresolvedReason =
  | 'several_candidates'
  | 'missing_code'
  | 'limit_reached'
  | 'index_incomplete'
  | 'evidence_outdated'
  | 'not_in_workspace'
export type UnavailableReason = 'not_indexed' | 'mappings_unavailable' | 'approval_unavailable'

/** Whether a link still holds, worked out on every read. It never says that the code works. */
export type LinkStatus =
  | { status: 'confirmed' | 'proposed' | 'rejected' }
  | { status: 'stale'; reason: StaleReason }
  | { status: 'unresolved'; reason: UnresolvedReason }
  | { status: 'unavailable'; reason: UnavailableReason }
export type LinkNotice =
  | 'source_advanced'
  | 'requirement_changed'
  | 'moved'
  /** Confirming this version ends the rule that counts now. */
  | 'rule_left_out'

export type ObligationStatus =
  | { status: 'confirmed' | 'proposed' }
  | { status: 'unmapped'; reason?: 'tests_only' }
  | { status: 'stale'; reason: StaleReason }
  | { status: 'unresolved'; reason: UnresolvedReason | 'several_proposals' }
  | { status: 'unavailable'; reason: UnavailableReason }

/** One place in the index now, with what the panel needs to show it. */
export type CurrentPlace = {
  path: string
  symbol: string
  range: SourceRange
  contentDigest: string
}

export type AlternativeView = {
  path: string | null
  symbol: string | null
  /** For a step: where its call led. */
  leadsTo: { path: string; symbol: string } | { name: string } | null
  /** Null when the index has no provable place for it, or when another alternative was chosen. */
  now: CurrentPlace | null
}

export type LinkView = {
  linkId: string
  mappingId: string
  /** Pass it back with a decision, which is refused when somebody else decided first. */
  revision: number
  kind: MappingKind
  notices: LinkNotice[]
  alternatives: AlternativeView[]
  choice: number | null
  rationale: string
  confidence: ProposalInput['confidence']
  expects: RunRule | null
  /** Of the confirmed versions in one workspace, the one whose rule runs are held against. */
  counts: boolean
  /** The confirmed version that counts once this one is rejected. */
  successor: { decidedAt: number | null; expects: RunRule | null } | null
  proposer: Proposer
  decidedOn: Exclude<Proposer, 'agent'> | null
  rejectionReason: string | null
  replaces: string | null
  /** The confirmed link that closed this gap. */
  closedBy: string | null
  approvalRevision: number
  generationId: string
  createdAt: number
  decidedAt: number | null
} & LinkStatus

/** Neither is known here, so no answer can be read as a passed or a failed check. */
export const ADVISORY = { checkOutcomes: 'unavailable', ownership: 'unavailable' } as const
