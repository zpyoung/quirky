import { z } from 'zod'
import { agentUsageQualitySchema } from './agent-usage'
import { projectScope } from './project-catalog'

// Codes are spelled out here, so a new one in Loops can't change a published contract unnoticed.

const count = z.number().int().nonnegative()
const time = count
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const code = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const slot = z.strictObject({ n: count, attempt: count })

export const LOOP_ATTEMPTS_SENT = 200
export const LOOP_DECISIONS_SENT = 200
export const LOOP_CHECKPOINTS_SENT = 250
export const LOOP_RESTORES_SENT = 50
export const LOOP_OWNER_DECISIONS_SENT = 200

const PAUSE_REASONS = [
  'user',
  'cap-iterations',
  'cap-time',
  'cap-cost',
  'no-progress',
  'protected-path',
  'agent-blocked',
  'agent-decide',
  'crashed',
  'usage-limit',
  'interrupted-by-restart',
  'unverifiable',
  'ask-before-next',
  'queue-exhausted',
  'measurement-unavailable',
  'checkpoint-recovery',
  'handoff'
] as const

export const decisionReason = z.enum([
  ...PAUSE_REASONS,
  'accepted',
  'objective-unmet',
  'retry-crashed',
  'stop-requested',
  'baseline',
  'verify',
  'confirm',
  'sample',
  'compare',
  'pacing',
  'user-typing',
  'agent-busy',
  'limit-reset',
  'sampling'
])
export const checkpointStanding = z.enum(['better', 'same', 'worse', 'unknown'])
export const restoreTrigger = z.enum(['automatic', 'user'])
export const restoreState = z.enum(['applying', 'applied', 'rolled-back', 'conflict'])
export const ownerDecisionKind = z.enum(['restore', 'reset'])
export const ownerDecisionState = z.enum([
  'pending',
  'approved',
  'declined',
  'superseded',
  'applied',
  'failed',
  'unknown'
])

const sessionPolicy = z.enum(['fresh', 'continue'])
const handoffPolicy = z.enum(['continue', 'handoff', 'evidence-only', 'clean', 'adaptive'])

const cost = z
  .strictObject({ micros: count.nullable(), quality: agentUsageQualitySchema })
  .refine(({ micros, quality }) => (micros === null) === (quality === 'unavailable'), {
    message: 'An unknown cost is null and unavailable, never zero'
  })

const attempt = z.strictObject({
  ...slot.shape,
  objectiveRevision: count.nullable(),
  sessionPolicy: sessionPolicy.nullable(),
  restored: z.boolean(),
  steered: z.boolean(),
  disposition: z.enum([
    'advanced',
    'unchanged',
    'regressed',
    'unverified',
    'crashed',
    'stopped',
    'interrupted'
  ]),
  startedAt: time,
  endedAt: time,
  activeMs: count.nullable(),
  waitingMs: count.nullable(),
  cost,
  changedPaths: count.nullable(),
  checks: z.strictObject({ passed: count, failed: count, unknown: count, dropped: count })
})

const decision = z.strictObject({
  seq: count,
  at: time,
  attempt: slot.nullable(),
  outcome: z.enum([
    'observing',
    'iterating',
    'waiting',
    'item-succeeded',
    'succeeded',
    'capped',
    'best-effort',
    'paused',
    'stopped'
  ]),
  reason: decisionReason.nullable(),
  progress: z.enum(['progress', 'no-material-change', 'regression', 'unknown']).nullable(),
  unmet: z.strictObject({ failed: count, unmeasured: count })
})

const checkpoint = z.strictObject({
  seq: count,
  at: time,
  attempt: slot.nullable(),
  objectiveRevision: count,
  standing: checkpointStanding,
  eligible: z.boolean(),
  withdrawn: z.boolean()
})

const restore = z.strictObject({
  seq: count,
  at: time,
  checkpoint: count,
  trigger: restoreTrigger.nullable(),
  state: restoreState.nullable()
})

const ownerDecision = z.strictObject({
  id: digest,
  kind: ownerDecisionKind.nullable(),
  state: ownerDecisionState.nullable(),
  askedAt: time,
  waitedMs: count.nullable()
})

export const listQuery = z.strictObject({
  projectKey: projectScope,
  cursor: digest.optional(),
  limit: z.number().int().min(1).max(50).default(25)
})

export const page = z.strictObject({
  items: z.array(z.strictObject({ id: digest, revision: digest })).max(50),
  cursor: digest.nullable()
})

export const readQuery = z.strictObject({ projectKey: projectScope, id: digest })

export const record = z.strictObject({
  version: z.literal(1),
  id: digest,
  revision: digest,
  /** Only `live` until something else can start a loop. */
  purpose: z.enum(['live', 'replay', 'shadow']),
  workspace: z.enum(['git', 'folder']),
  state: z.enum(['open', 'ended']),
  pauseReason: z.enum(PAUSE_REASONS).nullable(),
  /** `stopped` is neither a success nor a failure, and doesn't say who stopped it. */
  outcome: z.enum(['verified', 'finished-unverified', 'stopped']).nullable(),
  startedAt: time,
  endedAt: time.nullable(),
  iterations: count,
  objective: z.strictObject({
    class: z.enum(['standard', 'complete', 'improve', 'maintain']),
    revision: count.nullable(),
    /** Signals that must pass, by who judges them. */
    signals: z.strictObject({ command: count, evaluator: count, rubric: count })
  }),
  policy: z.strictObject({
    preset: z.enum(['until-done', 'interval', 'queue']),
    sessionPolicy,
    /** While set, it decides what a new worker inherits and `sessionPolicy` decides nothing. */
    handoff: handoffPolicy.nullable(),
    /** Progress advice: only recorded, or also acted on. */
    advice: z.enum(['advise', 'act']).nullable(),
    pacing: z.enum(['on-idle', 'interval']),
    asksBeforeNext: z.boolean(),
    checkpointRecovery: z.enum(['ask', 'automatic']).nullable(),
    limits: z.array(z.enum(['cost', 'time', 'iterations', 'resets', 'concurrency'])).max(5),
    edited: z.boolean()
  }),
  roles: z.strictObject({
    worker: z.strictObject({ agent: code, model: code.nullable() }),
    judge: z.enum(['claude', 'codex']).nullable()
  }),
  total: z.strictObject({
    /** Without what its owner typed in, which `assumedMicros` holds. */
    cost,
    assumedMicros: count,
    activeMs: count.nullable(),
    waitingMs: count.nullable()
  }),
  interventions: z.strictObject({
    steerNotes: count,
    limitsLoosened: z.strictObject({ personClient: count, other: count }).nullable(),
    /** Only the choice that stands now. Nobody keeps one that was replaced or taken back. */
    resultChosen: z.strictObject({ checkpoint: count, personClient: z.boolean() }).nullable()
  }),
  attempts: z.array(attempt).max(LOOP_ATTEMPTS_SENT),
  decisions: z.array(decision).max(LOOP_DECISIONS_SENT),
  checkpoints: z.array(checkpoint).max(LOOP_CHECKPOINTS_SENT),
  restores: z.array(restore).max(LOOP_RESTORES_SENT),
  ownerDecisions: z.array(ownerDecision).max(LOOP_OWNER_DECISIONS_SENT),
  omitted: z.strictObject({
    attempts: count,
    decisions: count,
    checkpoints: count,
    restores: count,
    ownerDecisions: count,
    /** Iterations with no attempt record: all of a Standard loop's. */
    iterations: count
  })
})

export type LoopHistoryListQuery = z.infer<typeof listQuery>
export type LoopHistoryPage = z.infer<typeof page>
export type LoopHistoryReadQuery = z.infer<typeof readQuery>
export type LoopRecord = z.infer<typeof record>
