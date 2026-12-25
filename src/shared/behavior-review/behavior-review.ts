// What a host tells its clients about how code behaves differently between two versions of it. Not
// tied to a turn: a turn, a branch or a review each name their own two versions.

import { z } from 'zod'
import { SystemExplorerPlaceSchema } from './system-explorer'
import { openEnum, salvagingArray } from '../zod-salvage'

/** The kinds this build can name, the ones a reviewer should see first at the top. */
export const BEHAVIOR_CHANGE_KINDS = [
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
] as const
export type BehaviorChangeKind = (typeof BEHAVIOR_CHANGE_KINDS)[number]

/** What could follow from a change, if the assumptions behind it hold. Nothing here was observed. */
export const BEHAVIOR_RISKS = [
  'sustained_polling',
  'later_failures_reach_callers',
  'calls_can_overlap',
  'later_steps_can_start_first',
  'write_newly_reachable',
  'call_can_be_skipped'
] as const

export const BEHAVIOR_UNKNOWNS = [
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
] as const

const HANDLING = ['awaited', 'joined', 'returned', 'detached'] as const
const count = z.number().int().nonnegative()
const line = z.number().int().positive()
const sideName = z.enum(['before', 'after'])

const place = z.object({ path: z.string(), symbol: z.string().nullable() })

/** Lines of one of the two versions, counted from 1. */
const passage = z.object({
  side: sideName,
  path: z.string(),
  line,
  endLine: line
})

const side = z.object({
  /** The bound on repeats; null when the analyzer found none. */
  limit: z.object({ value: z.number(), name: z.string().optional() }).nullable().optional(),
  delay: z
    .object({
      kind: openEnum(['fixed', 'capped', 'computed'], 'computed'),
      ms: z.number().optional()
    })
    .optional(),
  handling: openEnum(HANDLING, undefined).optional(),
  /** Names of the steps, in the order they are written. */
  order: z.array(z.string()).optional(),
  value: z.string().optional(),
  /** The conditions the step depends on, written as code. */
  conditions: z.array(z.string()),
  passages: z.array(passage)
})

const change = z.object({
  id: z.string(),
  kind: openEnum(BEHAVIOR_CHANGE_KINDS, 'code_changed'),
  materiality: openEnum(['high', 'medium', 'low'], 'medium'),
  capability: place,
  /** What can start this code, as far as the source shows. */
  triggers: z.array(place.extend({ name: z.string().optional() })),
  before: side.nullable(),
  after: side.nullable(),
  /** Steps that came, went or run under other conditions. */
  outcomes: z.array(
    z.object({
      name: z.string(),
      change: openEnum(
        ['added', 'removed', 'conditional', 'reordered', 'waiting', 'moved', 'touched'],
        'touched'
      )
    })
  ),
  risks: salvagingArray(
    z.object({ claim: z.enum(BEHAVIOR_RISKS), delayMs: z.number().optional() })
  ),
  unknowns: z.array(
    z.object({ reason: openEnum(BEHAVIOR_UNKNOWNS, 'unmodeled_code'), name: z.string().optional() })
  ),
  /** Tests that call this code. They show intent, never a result. */
  tests: z.array(place)
})

const version = z.object({
  /** The index this version was read from. */
  generation: z.string(),
  complete: z.boolean(),
  capturedAt: z.number()
})

export const BehaviorReviewSchema = z.object({
  /**
   * `pinned-trees`: the two versions are exactly the ones asked for. `folder-captures`: two captures
   * of a folder without revisions, which can hold other edits too.
   */
  basis: openEnum(['pinned-trees', 'folder-captures'], 'folder-captures'),
  before: version,
  after: version,
  /** Whether something was left out. An empty review never means that nothing changed. */
  partial: z.boolean(),
  /** Set when only this folder was compared, because the whole workspace is too large. */
  within: z.string().optional(),
  /** The most consequential first. */
  changes: salvagingArray(change),
  /** Changes there was no room for. */
  omitted: count,
  /** Changed files the analyzer didn't compare, such as ones in another language. */
  notCompared: count
})

export const BEHAVIOR_REVIEW_UNAVAILABLE = [
  /** No analyzer is enabled, or this caller may not use it. Which of the two is never said. */
  'not-enabled',
  /** The owner has to let the analyzer read this project. */
  'not-granted',
  'analyzer-outdated',
  /** A version was never captured or is gone. */
  'versions-gone',
  /** A folder without Git, with no two captures to compare. */
  'no-versions',
  /** Uncommitted files, or a review whose provider didn't name both commits. */
  'not-pinned',
  /** This repository doesn't have the commits. The host never fetches them on its own. */
  'not-fetched',
  /** The two commits share no history, so there is no version that both came from. */
  'no-common-base',
  'remote',
  'too-large',
  'failed'
] as const
export type BehaviorReviewUnavailable = (typeof BEHAVIOR_REVIEW_UNAVAILABLE)[number]

export const REQUIREMENT_VERDICTS = ['met', 'partial', 'missing', 'unverified'] as const
const verdict = openEnum(REQUIREMENT_VERDICTS, 'unverified').nullable()

/** Why a requirement isn't verified, for the reasons that need words beside its verdict. */
export const REQUIREMENT_REASONS = [
  'changed_during_review',
  'no_review',
  'files_changed',
  'text_changed',
  'corrected_since',
  'check_changed',
  'review_setup_changed',
  'other_machine',
  'reviewer_unsure',
  'withdrawn',
  'unknown'
] as const

const requirementFindings = z.object({
  /** When the verifier looked at the workspace. Null when it couldn't be asked. */
  checkedAtMs: z.number().nullable(),
  /** What the verdicts rest on. Only with `read` and `no_review` can anybody say what is verified. */
  verification: openEnum(
    ['read', 'no_review', 'timed_out', 'unread', 'unavailable'],
    'unavailable'
  ),
  /** False when part of what the owner approved wasn't read. */
  complete: z.boolean(),
  /** False when changes to linked code can be missing. */
  comparedComplete: z.boolean(),
  /** Only requirements whose linked code changed between the two versions. */
  changed: z.array(
    z.object({
      requirementId: z.string(),
      /** The approved scenarios whose links changed. A requirement can have none. */
      scenarios: z.array(z.object({ id: z.string(), title: z.string() })),
      hasMoreScenarios: z.boolean(),
      /** For the workspace at `checkedAtMs`. Null for one that isn't approved any more. */
      verdict,
      /** What the review behind `unverified` said, unless it ran while files changed. */
      recorded: verdict,
      why: z.array(openEnum(REQUIREMENT_REASONS, 'unknown')),
      changes: z.array(
        z.object({
          kind: openEnum(BEHAVIOR_CHANGE_KINDS, 'code_changed'),
          symbol: z.string().nullable()
        })
      ),
      /** More changes at its links than `changes` names. */
      hasMoreChanges: z.boolean(),
      /** Something changed near a link, and nobody can say whether it is the linked code. */
      hasUnclearChange: z.boolean()
    })
  ),
  changedOmitted: count,
  /** The requirements that aren't in `changed`. Null when nobody can count them. */
  others: z.object({ contradicted: count, unverified: count }).nullable(),
  /** Changes that no link leads to. */
  unlinkedChanges: count
})

/** What recorded runs of the two versions show about approved scenarios. It is no verdict. */
const observedRunResults = z.object({
  /** The same in plain English, exactly as `summary` ends with it. */
  text: z.string(),
  /** Operations that completed more than once where a person confirmed at most once. */
  findings: z.array(
    z.object({
      scenarioId: z.string(),
      title: z.string(),
      symbol: z.string(),
      run: z.string(),
      environment: z.string(),
      /** The version that the run says it used. */
      side: z.enum(['before', 'after']),
      completions: count
    })
  ),
  omitted: count,
  /** Runs whose version isn't indexed on the host. */
  notCompared: count,
  /** Set when all of those used one commit. */
  missingCommit: z.string().optional()
})

/** What the owner's verifier says about the approved requirements, beside a comparison. */
const requirementResults = z.object({
  state: openEnum(['reading', 'ready', 'objective_needed', 'not_indexed', 'failed'], 'failed'),
  /** The same in plain English, exactly as `summary` ends with it. */
  text: z.string(),
  /** Set when `ready`. */
  findings: requirementFindings.optional(),
  observed: observedRunResults.optional().catch(undefined)
})

export const BehaviorReviewStateSchema = z.discriminatedUnion('state', [
  /** Nothing was compared yet, and this read didn't ask to. */
  z.object({ state: z.literal('idle') }),
  z.object({
    state: z.literal('building'),
    phase: openEnum(['before', 'after', 'compare'], 'compare'),
    done: count,
    total: count
  }),
  z.object({
    state: z.literal('ready'),
    review: BehaviorReviewSchema,
    /** The whole answer in a few plain sentences, for a client that draws no list. */
    summary: z.string(),
    /** Where the System Explorer shows the same comparison. Older analyzers keep no such place. */
    explorer: SystemExplorerPlaceSchema.optional().catch(undefined),
    requirements: requirementResults.optional().catch(undefined)
  }),
  z.object({
    state: z.literal('unavailable'),
    reason: openEnum(BEHAVIOR_REVIEW_UNAVAILABLE, 'failed')
  })
])

export type BehaviorReviewState = z.infer<typeof BehaviorReviewStateSchema>
export type BehaviorReview = z.infer<typeof BehaviorReviewSchema>
export type RequirementResults = z.infer<typeof requirementResults>
export type ObservedRunResults = z.infer<typeof observedRunResults>
export type RequirementFindings = z.infer<typeof requirementFindings>
export type RequirementReason = (typeof REQUIREMENT_REASONS)[number]
export type BehaviorChange = z.infer<typeof change>
export type BehaviorSide = z.infer<typeof side>
export type BehaviorPassage = z.infer<typeof passage>
export type BehaviorPlace = z.infer<typeof place>
export type BehaviorRisk = (typeof BEHAVIOR_RISKS)[number]
export type BehaviorUnknown = (typeof BEHAVIOR_UNKNOWNS)[number]
