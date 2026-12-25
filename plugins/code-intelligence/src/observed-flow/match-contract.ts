import type { Known } from '@quirky/plugin-sdk/trajectory'
import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { flowInput, flowStep, type FlowResult } from '../flow/flow-contract'
import {
  observedSpan,
  runFile,
  type ObservationSummary,
  type PipelineAttempt
} from '../observation/observation-contract'
import type { RunBinding } from '../observation/run-binding'

/** Raise the number when the same spans and the same index would be matched in another way. */
export const MATCHER = 'span-steps@1'

export const MATCH_LIMITS = { spans: 2000, files: 4 }

const { index, start, requireCurrent, depth, nodes, cursor } = flowInput.shape

export const matchInput = z.strictObject({
  approvalId: digestSchema,
  /** An index of the build the run recorded. Any other is refused. */
  index,
  /** Where the flow starts, as in `trace_flow`. */
  start,
  requireCurrent,
  depth,
  nodes,
  /** Only the spans of one trace, by the digest that a span shows. */
  trace: digestSchema.optional(),
  /** Step manifests and source maps. Only one whose digest the run recorded is used. */
  files: z.array(runFile).max(MATCH_LIMITS.files).default([]),
  cursor
})
export type MatchInput = z.output<typeof matchInput>

const count = z.int().nonnegative()
const place = z.strictObject({ path: z.string(), symbol: z.string().nullable() })
export type Place = z.infer<typeof place>

const matchBasis = z.enum([
  /** The step manifest of the run names the function. */
  'step_manifest',
  /** The span names a file by its digest and a symbol in it. */
  'source_symbol',
  /** The function around the line and column of a file in the index. */
  'source_position',
  /** The same, after a source map whose sources are files of the index. */
  'source_map',
  /** The span started inside another one, whose function leads to it in only one way. */
  'parent_span'
])
export type MatchBasis = z.infer<typeof matchBasis>

const spanMatch = z.strictObject({
  /**
   * `explicit`: the run itself names one function, which one step leads to. `inferred`: a position,
   * a map or the parent span was needed for that. `ambiguous`: several fit, and none is chosen.
   */
  status: z.enum(['explicit', 'inferred', 'ambiguous', 'unmatched']),
  basis: z.array(matchBasis),
  reason: z.string().optional(),
  /** The function the span ran in. There can be one without a step, when the flow doesn't reach it. */
  place: place.nullable(),
  steps: z.array(digestSchema),
  /** Functions that fit equally well. */
  candidates: z.array(place).optional(),
  omitted: count.optional()
})
export type SpanMatch = z.infer<typeof spanMatch>

const spanOutcome = z.enum(['reported_ok', 'reported_error', 'unknown'])
export type SpanOutcome = z.infer<typeof spanOutcome>

const orderBasis = z.enum(['sequence', 'parent', 'link'])

export const matchedSpan = observedSpan
  .pick({
    id: true,
    trace: true,
    parent: true,
    links: true,
    stream: true,
    sequence: true,
    durationMicros: true,
    operation: true
  })
  .extend({
    /** What the program said. `reported_error` doesn't mean that the work wasn't done. */
    outcome: spanOutcome,
    gaps: z.array(z.string()),
    match: spanMatch,
    /** Spans that started earlier for sure. Nothing says when a span ended. */
    startedAfter: z.array(z.strictObject({ span: digestSchema, basis: orderBasis }))
  })
export type MatchedSpan = z.infer<typeof matchedSpan>
export type StartedAfter = MatchedSpan['startedAfter'][number]

export const observedStep = flowStep.extend({
  observation: z.strictObject({
    /**
     * `observed`: a span ran in the function this step leads to. It doesn't say who called it.
     * `unknown` covers code that ran and code that didn't. Nothing tells the two apart.
     */
    status: z.enum(['observed', 'ambiguous', 'unknown']),
    reason: z.enum(['no_span', 'not_instrumented', 'instrumentation_unknown']).optional(),
    spans: z.array(digestSchema),
    omitted: count.optional()
  })
})
export type ObservedStep = z.infer<typeof observedStep>

/** Two or more spans that did the same operation in the same function. */
export type StepAttempts = {
  operation: string
  place: Place
  /**
   * `linked`: each but the first names an earlier one it repeats. Two that repeat the same one have
   * no order between them. `sequence`: one program started them in this order, and nothing says that
   * a later one repeats an earlier one. `unordered`: neither is known.
   */
  relation: 'linked' | 'sequence' | 'unordered'
  spans: { span: string; repeats: string[]; outcome: SpanOutcome }[]
  omitted: number
}

export type ObservedFailure = {
  span: string
  steps: string[]
  /** The program saw an error. Its owner knows whether the work was done, and this answer doesn't. */
  effect: 'uncertain'
  /** Spans that say they repeat this one, for the same operation in the same function. */
  repeatedBy: string[]
}

type Generation = NonNullable<FlowResult['generation']>

type Refusal = {
  status: 'stale' | 'unavailable'
  reason: string
  matcher: typeof MATCHER
  /** The index that was refused, so a reader sees which build it is of. */
  generation?: Generation
}

export type MatchResult = Refusal | MatchAnswer

export type MatchAnswer = {
  /**
   * `ok`: every span the programs made is here without a gap, and it is known which functions they
   * record. That can still leave steps unknown. `partial`: part of that is missing or not known.
   */
  status: 'ok' | 'partial' | 'empty'
  reason?: string
  matcher: typeof MATCHER
  generation: Generation
  /** Where every span in the answer comes from. It describes this build and no other. */
  run: {
    approvalId: string
    binding: RunBinding
    provenance: { basis: 'imported'; host: string; exports: string[]; exportsOmitted: number }
    /** As the caller of `request_observations` said it. Pipelines wasn't asked. */
    pipelineAttempt: (PipelineAttempt & { basis: 'declared' }) | null
  }
  /**
   * `current`: the tree this index was made from is still the same. Anything else is history:
   * `not_checked` wasn't compared, and `base_commit` is a commit someone chose.
   */
  workspace: 'current' | 'not_checked' | 'base_commit'
  steps: ObservedStep[]
  /** By program and then by sequence. The position in this list orders nothing by itself. */
  spans: MatchedSpan[]
  /** Rows in the whole answer: its steps, then its spans. */
  total: { steps: number; spans: number }
  cursor: string | null
  attempts: StepAttempts[]
  failures: ObservedFailure[]
  coverage: {
    steps: Record<ObservedStep['observation']['status'], number> & {
      /** Steps whose function the run's step manifests name. */
      instrumented: Known<number>
    }
    /** Of the spans this question asked for, one count for each kind of match. */
    matches: Record<SpanMatch['status'], number>
    /** Of the whole run, like everything below. */
    spans: {
      held: number
      /** Spans the programs say they made, before sampling. */
      expected: Known<number>
    }
    refused: ObservationSummary['refused']
    missingParents: number
    streams: ObservationSummary['streams']
    omittedStreams: number
  }
  files: { use: 'step_manifest' | 'source_map' | null; reason?: string }[]
  limits: (FlowResult['limits'][number] | 'spans')[]
  omitted: { spans: number; attempts: number; failures: number }
  /** The flow around the start, as `trace_flow` gives it. */
  flow: Pick<FlowResult, 'evidence' | 'surfaces' | 'ownership'> & {
    omitted: FlowResult['omitted']
  }
  /** A step or function without a span is never shown as code that didn't run. */
  absence: 'not_established'
  /** Spans pass no check. */
  checkOutcomes: 'unavailable'
}
