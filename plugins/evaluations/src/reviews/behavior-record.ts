import { z } from 'zod'

/**
 * What a behaviour comparison says about one case. It copies `behaviorResult` in Code Intelligence,
 * because each plugin is built alone, and leaves out the IDs of its indexes, quotes and free text.
 * No text may hold white space, so a record can't carry prose to a reviewer.
 */
const word = z.string().regex(/^\S{1,1024}$/)
const digest = z.string().regex(/^[0-9a-f]{32}$/)
const count = z.int().nonnegative()
const range = z.tuple([count, count, count, count])
const sideName = z.enum(['before', 'after'])
const stepKind = z.enum([
  'entry',
  'call',
  'may_dispatch',
  'callback',
  'queued',
  'declaration',
  'reference'
])
const stepStatus = z.enum(['resolved', 'candidate', 'ambiguous', 'dynamic', 'unresolved'])

/** The part of the app that a folder belongs to. */
const surface = z.union([
  z.enum([
    'mobile',
    'preload',
    'desktop-renderer',
    'cli',
    'runtime',
    'desktop-main',
    'shared',
    'other'
  ]),
  z.string().regex(/^plugin:[\w.-]{1,128}$/)
])

const site = z.strictObject({
  path: word,
  symbol: word.nullable(),
  surface,
  test: z.literal(true).optional()
})
const citation = z.strictObject({
  side: sideName,
  role: z.enum(['step', 'condition', 'value', 'declaration', 'handler']),
  path: word,
  contentDigest: z.string().regex(/^[0-9a-f]{64}$/),
  range
})
const operand = z.discriminatedUnion('is', [
  z.strictObject({ is: z.enum(['name', 'call']), label: word }),
  z.strictObject({ is: z.literal('number'), value: z.number(), label: word.optional() }),
  z.strictObject({ is: z.literal('text'), digest: z.string().regex(/^[0-9a-f]{16}$/) }),
  z.strictObject({ is: z.literal('constant'), value: z.enum(['true', 'false', 'null']) }),
  z.strictObject({ is: z.literal('other') })
])
const condition = z.strictObject({
  kind: z.enum(['branch', 'nullish', 'case', 'default', 'loop', 'catch']),
  runsWhen: z.enum(['holds', 'fails']),
  earlyExit: z.literal(true).optional(),
  join: z.enum(['one', 'all', 'any', 'mixed']).optional(),
  terms: z.array(
    z.strictObject({
      op: z.enum(['===', '==', '<', '>', 'in', 'instanceof', 'truthy']),
      negated: z.literal(true).optional(),
      left: operand,
      right: operand.optional(),
      range
    })
  ),
  termsOmitted: count.optional(),
  range
})
const observed = z.strictObject({
  site,
  path: z.array(site.extend({ kind: stepKind, status: stepStatus })),
  conditions: z.array(condition),
  conditionsOmitted: count.optional(),
  limit: z.strictObject({ value: z.number(), label: word.optional() }).nullable().optional(),
  delay: z
    .strictObject({ kind: z.enum(['fixed', 'capped', 'computed']), ms: z.number().optional() })
    .optional(),
  handling: z.enum(['awaited', 'joined', 'returned', 'detached']).optional(),
  order: z.array(word).optional(),
  value: operand.optional(),
  citations: z.array(citation).min(1),
  citationsOmitted: count.optional()
})
const transport = z.enum([
  'electron-ipc',
  'electron-push',
  'preload-bridge',
  'runtime-rpc',
  'event',
  'plugin-command',
  'plugin-request',
  'plugin-export',
  'plugin-job'
])
const place = z.strictObject({ path: word, range })
const outcome = z.strictObject({
  kind: z.enum(['call', 'write', 'delete', 'await', 'yield', 'return', 'throw', 'function']),
  name: word,
  change: z.enum(['added', 'removed', 'conditional', 'reordered', 'waiting', 'moved', 'touched']),
  before: place.optional(),
  after: place.optional()
})

const inferredClaim = z.enum([
  'sustained_polling',
  'later_failures_reach_callers',
  'calls_can_overlap',
  'later_steps_can_start_first',
  'write_newly_reachable',
  'call_can_be_skipped'
])
const inference = z.strictObject({
  claim: inferredClaim,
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
    'limit_source_unproven',
    'delay_source_unproven',
    'matched_by_similarity',
    'callers_not_found',
    'callers_not_followed'
  ]),
  name: word.optional(),
  path: word.optional(),
  range: range.optional()
})

const changeKind = z.enum([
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
  'code_changed'
])
const change = z.strictObject({
  id: digest,
  kind: changeKind,
  materiality: z.enum(['high', 'medium', 'low']),
  capability: site,
  match: z.strictObject({
    basis: z.enum(['name', 'same_code', 'similar', 'ambiguous', 'none']),
    candidates: z.array(citation.extend({ symbol: word })).optional(),
    candidatesOmitted: count.optional()
  }),
  triggers: z.array(
    site.extend({
      status: stepStatus,
      via: z.strictObject({ transport, name: word.nullable() }).optional()
    })
  ),
  before: observed.nullable(),
  after: observed.nullable(),
  outcomes: z.array(outcome),
  outcomesOmitted: count.optional(),
  inferred: z.array(inference),
  unknowns: z.array(unknown),
  unknownsOmitted: count.optional(),
  tests: z.array(z.strictObject({ id: digest, path: word, symbol: word.nullable() })),
  testsOmitted: count.optional()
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
  path: word.optional(),
  count: count.optional()
})

/** The comparison and its version, which changes when equal files would give another answer. */
export const comparerSchema = z.string().regex(/^behavior-diff@[1-9]\d{0,5}$/)

export const behaviorRecordSchema = z.strictObject({
  /** Of a comparison that took place. One that couldn't is no record. */
  status: z.enum(['ok', 'partial', 'empty']),
  reason: z.literal('no_change_found').optional(),
  comparer: comparerSchema,
  changes: z.array(change),
  total: count,
  limits: z.array(
    z.enum(['depth', 'nodes', 'time', 'source_bytes', 'matches', 'index_coverage', 'changes'])
  ),
  gaps: z.array(gap),
  gapsOmitted: count.optional(),
  compared: z.strictObject({
    changedFiles: count,
    sameCode: count,
    testFiles: count,
    functions: count
  }),
  omitted: z.strictObject({ high: count, medium: count, low: count }),
  equivalence: z.literal('not_established'),
  checkOutcomes: z.literal('unavailable')
})
export type BehaviorRecord = z.infer<typeof behaviorRecordSchema>

/** What a record can state: a change that it read, or a claim that it inferred. */
export const recordedStatementSchema = z.enum([...changeKind.options, ...inferredClaim.options])
export type RecordedStatement = z.infer<typeof recordedStatementSchema>
