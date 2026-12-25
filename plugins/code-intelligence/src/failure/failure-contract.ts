import { z } from 'zod'
import { conditionView } from '../behavior/behavior-contract'
import { digestSchema } from '../content-digest'
import { contract, flowInput, flowResult, flowSite, stepStatus } from '../flow/flow-contract'
import { relativePath } from '../refresh/index-view'

/** Raise the number when the same index would give other categories or IDs. */
export const ANALYZER = 'failure-paths@1'

const { index, start, requireCurrent, depth, cursor } = flowInput.shape
const count = z.int().nonnegative()
const range = z.tuple([count, count, count, count])

const failureKind = z.enum([
  /** The step answers with a failure. */
  'rejection',
  /** The step gives up waiting for an answer. */
  'timeout',
  /** What answers can't be reached, such as a disconnected host or a disabled plugin. */
  'unavailable',
  /** The step was carried out, or may have been, and its answer never came back. */
  'lost_acknowledgement'
])

export const failureInput = z.strictObject({
  index,
  /** Where the flow begins. Everything in the answer is about flows from here. */
  start,
  /** The step that fails: one call, every call of a function, or every sender of a contract. */
  target: z.union([
    /** A call by its range, as trace_flow and read_module cite it. */
    z.strictObject({ path: relativePath, range, contentDigest: z.string().max(128).optional() }),
    start
  ]),
  fault: failureKind,
  requireCurrent,
  /** How many calls lie at most between the start and the step, and how many callers to follow. */
  depth,
  /** Steps in the whole answer, those nearest to the failure first. */
  steps: z.int().min(1).max(400).default(150),
  cursor
})

const citation = z.strictObject({
  role: z.enum([
    'failure',
    'handler',
    'exit',
    'join',
    'finally',
    'step',
    'condition',
    'value',
    'declaration'
  ]),
  path: z.string(),
  contentDigest: z.string(),
  range
})

export const category = z.enum([
  /** Doesn't run in the attempt that fails: it waits for the step, and nothing takes the failure. */
  'stopped',
  /** Doesn't run in the attempt that fails: its handler returns, throws or jumps before it. */
  'unreachable',
  /** Runs as an explicit fallback, or after one. */
  'recovered',
  /** Runs the same with and without the failure, as far as the functions in this answer go. */
  'independent',
  /** The failure can change whether, when or with what it runs. */
  'affected',
  /** The source doesn't say. */
  'unknown'
])

const stepReason = z.enum([
  'waits_for_failed_step',
  'handler_exits',
  'fallback_runs',
  'continues_after_fallback',
  'precedes_failure',
  'started_alongside',
  'not_waited_for',
  'runs_in_finally',
  'handler_rethrows',
  'depends_on_branch',
  'handler_outcome_varies',
  'after_retries',
  'fallback_value',
  'dispatch_not_proven',
  'join_can_settle_otherwise',
  'may_be_cancelled',
  'finally_can_end_it',
  'dependency_outcome_unknown',
  'promise_kept',
  'promise_handed_over',
  'sync_or_async_unknown',
  'callback_receiver_unknown',
  'generator_consumer_unknown',
  'syntax_errors'
])

const stepNote = z.enum([
  /** An effect that already happened, or may have, when the step fails. */
  'effect_before_failure',
  /** A retry runs it again. */
  'repeated',
  /** A later attempt that succeeds still gets to it. */
  'retry_can_reach_it',
  /** It repeats an effect and no argument looks like a key by which the target could notice. */
  'no_idempotency_evidence',
  /** Its name says that it undoes something. Nothing proves that it does. */
  'may_compensate',
  /** It stops timers or work that is still running. */
  'cancels'
])

const affectedStep = z.strictObject({
  id: digestSchema,
  /** The frame this was decided in. One place in the code can have a different part in another. */
  frame: digestSchema,
  category,
  reason: stepReason,
  kind: z.enum(['call', 'write', 'delete']),
  name: z.string(),
  site: flowSite,
  /** The functions between the frame and this step. Empty for a step of the frame itself. */
  through: z.array(z.string()),
  citation,
  /** What decides the category. Never empty. */
  basis: z.array(citation).min(1),
  /** Conditions of this step that the failed step doesn't share. */
  conditions: z.array(conditionView),
  conditionsOmitted: count.optional(),
  assumptions: z.array(
    z.enum([
      /** Nothing in the fallback fails in turn. */
      'handler_completes',
      /** Work that already runs isn't cancelled by code this analyzer can't see. */
      'not_cancelled_elsewhere',
      'call_is_asynchronous'
    ])
  ),
  notes: z.array(stepNote),
  /** The step whose effect this one may undo. Matched by name only. */
  compensates: z.strictObject({ name: z.string(), citation }).optional(),
  /** An argument that looks like a key. Whether the target checks it isn't known. */
  repeatKey: z.string().optional()
})

const recovery = z.strictObject({
  kind: z.enum(['catch', 'rejection_handler', 'settled_join', 'finally']),
  /** How the handler can end. Only one entry means that every way through it ends like that. */
  ends: z.array(
    z.enum([
      'continues',
      'returns',
      'throws',
      'next_turn',
      'leaves_loop',
      'leaves_switch',
      'jumps_to_label'
    ])
  ),
  citations: z.array(citation).min(1)
})

/** One function the failure passes through, seen from the call in it that fails. */
const frame = z.strictObject({
  id: digestSchema,
  flow: digestSchema,
  /** The frame the failure came from. Null for the first boundary, where the step itself fails. */
  parent: digestSchema.nullable(),
  function: flowSite,
  /** `callers` lead to the start. The question is not about them, but the failure can reach them. */
  scope: z.enum(['flow', 'callers']),
  call: z.strictObject({ name: z.string(), citation }),
  via: contract.optional(),
  status: stepStatus,
  /** What the code does with the promise or the error. */
  handling: z.enum([
    'thrown',
    'awaited',
    'returned',
    'not_waited_for',
    'fallback_value',
    'unknown'
  ]),
  result: z.enum([
    'recovered',
    /** Goes on to the caller of the function. */
    'leaves',
    /** A handler takes the failure under some conditions only. */
    'depends',
    /** The function goes on without noticing. */
    'unnoticed',
    'unknown'
  ]),
  reason: stepReason.optional(),
  recoveries: z.array(recovery),
  /** What has to hold for the call to run at all. */
  conditions: z.array(conditionView),
  conditionsOmitted: count.optional()
})

const flow = z.strictObject({
  id: digestSchema,
  failed: z.strictObject({
    name: z.string(),
    site: flowSite,
    citation,
    status: stepStatus,
    repeatKey: z.string().optional()
  }),
  /**
   * What is known about the work the step asked for. `uncertain`: it may have been done, and only
   * its owner can tell. `reported_failed`: it answered with a failure and can still be half done.
   */
  remote: z.enum(['uncertain', 'reported_failed'])
})

const retry = z.strictObject({
  id: digestSchema,
  frame: digestSchema,
  /**
   * `recursion`: a handler gets back to the function it is in. `handler`: it calls the same target
   * again. Its arguments can differ.
   */
  form: z.enum(['loop', 'timer', 'handler', 'recursion']),
  /** What runs again. */
  repeats: z.string(),
  /** How many times. Says nothing about how long each pause is. */
  attempts: z.strictObject({
    state: z.enum(['capped', 'once', 'one_per_member', 'no_cap_found']),
    /** The number the source compares with. Whether the first attempt counts is up to its counter. */
    value: z.number().optional(),
    label: z.string().optional()
  }),
  /** How long the pause between two attempts is. Says nothing about how many there are. */
  delay: z.strictObject({
    state: z.enum(['none_found', 'fixed', 'capped', 'computed']),
    ms: z.number().optional()
  }),
  conditions: z.array(conditionView),
  conditionsOmitted: count.optional(),
  citations: z.array(citation).min(1)
})

const risk = z.strictObject({
  kind: z.enum([
    /** A retry asks for work whose first request may have been carried out. */
    'duplicate_dispatch',
    'no_retry_cap_found',
    /** Nothing in the source takes the failure. */
    'missing_handler'
  ]),
  frame: digestSchema,
  retry: digestSchema.optional(),
  /** For a repeated request: whether it carries something that looks like a key. */
  evidence: z.enum(['key_passed', 'none_found']).optional(),
  citations: z.array(citation).min(1)
})

const unknown = z.strictObject({
  reason: z.enum([
    'search_truncated',
    'dispatch_not_resolved',
    'callers_not_found',
    'fallback_not_read',
    'limit_source_unproven',
    'delay_source_unproven',
    'may_repeat_for_another_item',
    ...stepReason.extract([
      'promise_kept',
      'promise_handed_over',
      'sync_or_async_unknown',
      'callback_receiver_unknown',
      'generator_consumer_unknown',
      'syntax_errors'
    ]).options
  ]),
  name: z.string().optional(),
  path: z.string().optional(),
  range: range.optional()
})

export const failureResult = z.strictObject({
  /** `empty`: the index was read, and no flow from the start was found to reach the step. */
  status: flowResult.shape.status,
  reason: z.string().optional(),
  analyzer: z.literal(ANALYZER),
  fault: failureKind,
  generation: flowResult.shape.generation,
  /** Each place where the step fails, with its own frames and steps. */
  flows: z.array(flow),
  /** The first frame of a flow is the first boundary the failure reaches. */
  frames: z.array(frame),
  retries: z.array(retry),
  risks: z.array(risk),
  /** In the order they are written, frame by frame. */
  steps: z.array(affectedStep),
  /** Steps in the whole answer, of which this is one page. */
  total: count,
  /** How many steps of the whole answer are in each category. */
  summary: z.record(category, count),
  cursor: z.string().nullable(),
  unknowns: z.array(unknown),
  limits: flowResult.shape.limits,
  omitted: z.strictObject({
    /** Functions that lead further and weren't looked into. */
    unvisited: count,
    /** Calls on values no index can place. */
    dynamicCalls: count,
    /** Steps of branches the failed step excludes, or of handlers for other failures. */
    otherBranches: count,
    steps: count,
    flows: count,
    frames: count,
    unknowns: count
  }),
  /** Read from the source. Nothing was run, interrupted, sent or changed. */
  basis: z.literal('static'),
  /** Only the owner of an operation can say what happened to it and whether to repeat it. */
  replay: z.literal('owner_decides')
})

export type FailureInput = z.output<typeof failureInput>
export type FailureResult = z.infer<typeof failureResult>
export type FaultKind = z.infer<typeof failureKind>
export type Category = z.infer<typeof category>
export type StepReason = z.infer<typeof stepReason>
export type StepNote = z.infer<typeof stepNote>
export type AffectedStep = z.infer<typeof affectedStep>
export type FailureFrame = z.infer<typeof frame>
export type FailureFlow = z.infer<typeof flow>
export type FailureRetry = z.infer<typeof retry>
export type FailureRisk = z.infer<typeof risk>
export type FailureUnknown = z.infer<typeof unknown>
export type FailureCitation = z.infer<typeof citation>
export type Recovery = z.infer<typeof recovery>
