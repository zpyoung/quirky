import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { flowInput, flowResult, flowSite, stepStatus } from '../flow/flow-contract'
import { relativePath } from '../refresh/index-view'

/** Raise the number when the same two indexes would give other changes or IDs. */
export const COMPARER = 'behavior-diff@1'

const { index, requireCurrent, cursor } = flowInput.shape
const count = z.int().nonnegative()
const range = z.tuple([count, count, count, count])
const sideName = z.enum(['before', 'after'])

export const behaviorInput = z.strictObject({
  /** The baseline. An index that is gone is never replaced by another one. */
  before: index,
  after: index,
  /** Compare only these files. The rest of both indexes still serves to follow callers. */
  paths: z.array(relativePath).min(1).max(100).optional(),
  /** Answer only when `after` still describes its workspace. A baseline is old by design. */
  requireCurrent,
  /** How many callers to follow from a changed function to what starts it. */
  depth: z.int().min(1).max(8).default(4),
  /** Changes in the whole answer, the most material first. */
  changes: z.int().min(1).max(200).default(60),
  /** Adds the cited lines, read from the pinned source under today's grant. */
  quotes: z.boolean().default(false),
  cursor
})

/** `side` says which of the two sources to open. The digest pins the text the range belongs to. */
const citation = z.strictObject({
  side: sideName,
  role: z.enum(['step', 'condition', 'value', 'declaration', 'handler']),
  path: z.string(),
  contentDigest: z.string(),
  range,
  quote: z.string().optional()
})

const operand = z.discriminatedUnion('is', [
  z.strictObject({ is: z.enum(['name', 'call']), label: z.string() }),
  /** `label` is the constant that holds the number. */
  z.strictObject({ is: z.literal('number'), value: z.number(), label: z.string().optional() }),
  /** Text the index only knows by its digest. */
  z.strictObject({ is: z.literal('text'), digest: z.string() }),
  z.strictObject({ is: z.literal('constant'), value: z.enum(['true', 'false', 'null']) }),
  z.strictObject({ is: z.literal('other') })
])

const conditionTerm = z.strictObject({
  op: z.enum(['===', '==', '<', '>', 'in', 'instanceof', 'truthy']),
  negated: z.literal(true).optional(),
  left: operand,
  right: operand.optional(),
  range
})

const conditionView = z.strictObject({
  kind: z.enum(['branch', 'nullish', 'case', 'default', 'loop', 'catch']),
  /** Whether the step runs when the condition holds or when it doesn't. */
  runsWhen: z.enum(['holds', 'fails']),
  /** Set when an earlier `return` or `throw` is what makes the step depend on it. */
  earlyExit: z.literal(true).optional(),
  join: z.enum(['one', 'all', 'any', 'mixed']).optional(),
  terms: z.array(conditionTerm),
  termsOmitted: count.optional(),
  range
})

/** What the code does with the promise a call can give. */
export const handling = z.enum(['awaited', 'joined', 'returned', 'detached'])

const hop = flowSite.extend({ kind: z.string(), status: stepStatus })

/** What one source says. Every field is read from the syntax, and none says that the code ran. */
const observed = z.strictObject({
  site: flowSite,
  /** How a trigger reaches this place, the trigger first. Empty when none was found or followed. */
  path: z.array(hop),
  conditions: z.array(conditionView),
  conditionsOmitted: count.optional(),
  /** The bound on repeats, or null when the analyzer found none. */
  limit: z.strictObject({ value: z.number(), label: z.string().optional() }).nullable().optional(),
  delay: z
    .strictObject({
      kind: z.enum(['fixed', 'capped', 'computed']),
      ms: z.number().optional()
    })
    .optional(),
  handling: handling.optional(),
  /** Names of the steps in the order they are written. */
  order: z.array(z.string()).optional(),
  value: operand.optional(),
  citations: z.array(citation).min(1),
  citationsOmitted: count.optional()
})

const outcome = z.strictObject({
  kind: z.enum(['call', 'write', 'delete', 'await', 'yield', 'return', 'throw', 'function']),
  name: z.string(),
  /** `conditional`: still there, but it depends on something else now. */
  change: z.enum(['added', 'removed', 'conditional', 'reordered', 'waiting', 'moved', 'touched']),
  before: z.strictObject({ path: z.string(), range }).optional(),
  after: z.strictObject({ path: z.string(), range }).optional()
})

const inference = z.strictObject({
  claim: z.enum([
    /** Nothing the analyzer found ends the repeats while the condition holds. */
    'sustained_polling',
    'later_failures_reach_callers',
    'calls_can_overlap',
    'later_steps_can_start_first',
    'write_newly_reachable',
    'call_can_be_skipped'
  ]),
  /** Always conditional: the claim follows from the source only when every assumption holds. */
  basis: z.literal('conditional'),
  assumptions: z.array(
    z.enum([
      'condition_keeps_holding',
      'condition_can_differ',
      'target_matched_by_name',
      'call_is_asynchronous',
      'call_can_fail',
      'no_unmodeled_exit',
      'function_is_called'
    ])
  ),
  /** For repeats, the longest pause between two of them that the code sets. */
  delayMs: z.number().optional()
})

const unknown = z.strictObject({
  side: sideName,
  reason: z.enum([
    'dynamic_call',
    'ambiguous_call',
    'unresolved_call',
    'callback_may_not_run',
    'unmodeled_code',
    'delay_source_unproven',
    'matched_by_similarity',
    'callers_not_found',
    'callers_not_followed'
  ]),
  name: z.string().optional(),
  path: z.string().optional(),
  range: range.optional()
})

export const changeKind = z.enum([
  'retry_limit_changed',
  'retry_condition_changed',
  'retry_delay_changed',
  'retry_added',
  'retry_removed',
  'catch_removed',
  'guard_inverted',
  'limit_changed',
  'guard_removed',
  'guard_added',
  'guard_changed',
  'wait_changed',
  'write_added',
  'write_removed',
  'target_changed',
  'order_changed',
  'exit_added',
  'exit_removed',
  'exit_changed',
  'catch_added',
  'call_added',
  'call_removed',
  'function_removed',
  'function_added',
  'match_ambiguous',
  'step_moved',
  'function_moved',
  /** The source differs here and the analyzer can't say what that does. */
  'code_changed'
])

const change = z.strictObject({
  /** The same for equal files, whichever workspace, commit or index they were read from. */
  id: digestSchema,
  kind: changeKind,
  materiality: z.enum(['high', 'medium', 'low']),
  /** The function that changed, by its place in the later source that has it. */
  capability: flowSite,
  match: z.strictObject({
    /** `ambiguous` pairs nothing. `none` means that one side has no counterpart. */
    basis: z.enum(['name', 'same_code', 'similar', 'ambiguous', 'none']),
    candidates: z.array(citation.extend({ symbol: z.string() })).optional(),
    candidatesOmitted: count.optional()
  }),
  triggers: z.array(
    flowSite.extend({
      status: stepStatus,
      via: z.strictObject({ transport: z.string(), name: z.string().nullable() }).optional()
    })
  ),
  before: observed.nullable(),
  after: observed.nullable(),
  outcomes: z.array(outcome),
  outcomesOmitted: count.optional(),
  /** What could follow. Never something that was observed. */
  inferred: z.array(inference),
  unknowns: z.array(unknown),
  unknownsOmitted: count.optional(),
  /** Tests that call or import this code. Their source shows intent, not a result. */
  tests: z.array(
    z.strictObject({ id: digestSchema, path: z.string(), symbol: z.string().nullable() })
  ),
  testsOmitted: count.optional()
})

const pinned = flowResult.shape.generation.unwrap().extend({
  contentDigest: digestSchema,
  extractorVersion: count,
  schemaVersion: count
})

const gap = z.strictObject({
  side: sideName.optional(),
  reason: z.enum([
    'generation_unavailable',
    'not_indexed',
    'extractor_outdated',
    'scope_differs',
    'index_incomplete',
    'file_not_captured',
    'syntax_errors',
    'not_parsed',
    'unsupported_files',
    'manifest_not_compared',
    'change_not_located',
    'too_many_steps',
    'files_not_compared',
    'callers_not_followed',
    'source_unavailable'
  ]),
  /** Only a file that an index holds or the question names, never one that both left out. */
  path: z.string().optional(),
  count: count.optional(),
  detail: z.string().optional()
})

export const behaviorResult = z.strictObject({
  /**
   * `empty`: both sources were read in full and no change was found, which doesn't make them equal.
   * `partial`: `gaps` and `limits` say what was left out.
   */
  status: z.enum(['ok', 'partial', 'empty', 'stale', 'unavailable']),
  reason: z.string().optional(),
  comparer: z.literal(COMPARER),
  before: pinned.nullable(),
  after: pinned.nullable(),
  changes: z.array(change),
  /** Changes in the whole answer, of which this is one page. */
  total: count,
  cursor: z.string().nullable(),
  limits: z.array(z.enum([...flowResult.shape.limits.element.options, 'changes'])),
  gaps: z.array(gap),
  gapsOmitted: count.optional(),
  compared: z.strictObject({
    changedFiles: count,
    /** Files where only comments, layout or types differ. */
    sameCode: count,
    /** Changed test files, which aren't compared. */
    testFiles: count,
    functions: count
  }),
  /** Changes that `changes` had no room for, by how material they are. */
  omitted: z.strictObject({ high: count, medium: count, low: count }),
  /** A comparison never shows that two sources behave the same. */
  equivalence: z.literal('not_established'),
  /** This analysis runs nothing and receives no results of checks. */
  checkOutcomes: z.literal('unavailable')
})

export type BehaviorInput = z.output<typeof behaviorInput>
export type BehaviorResult = z.infer<typeof behaviorResult>
export type BehaviorChange = z.infer<typeof change>
export type ChangeKind = z.infer<typeof changeKind>
export type SideName = z.infer<typeof sideName>
export type SideCitation = z.infer<typeof citation>
export type ConditionView = z.infer<typeof conditionView>
export type ConditionTerm = z.infer<typeof conditionTerm>
export type OperandView = z.infer<typeof operand>
export type ObservedSide = z.infer<typeof observed>
export type Outcome = z.infer<typeof outcome>
export type Inference = z.infer<typeof inference>
export type Unknown = z.infer<typeof unknown>
export type Handling = z.infer<typeof handling>
export type Gap = z.infer<typeof gap>
export type PinnedSource = z.infer<typeof pinned>
