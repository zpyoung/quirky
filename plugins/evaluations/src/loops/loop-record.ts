import { z } from 'zod'

const count = z.number().int().nonnegative()
const cost = z.object({
  micros: count.nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})

/** The host waits for a limit's reset by itself, or pauses when a person has to resume the loop. */
const USAGE_LIMIT_WAITS = new Set(['limit-reset', 'usage-limit'])

/** Codes that nothing here decides on stay text, because a newer host may add some. */
const headSchema = z.object({
  revision: z.string(),
  purpose: z.string(),
  workspace: z.enum(['git', 'folder']),
  state: z.enum(['open', 'ended']),
  pauseReason: z.string().nullable(),
  outcome: z.enum(['verified', 'finished-unverified', 'stopped']).nullable(),
  startedAt: count,
  endedAt: count.nullable(),
  iterations: count,
  objective: z.object({
    class: z.string(),
    signals: z.object({ command: count, evaluator: count, rubric: count })
  }),
  policy: z.object({
    preset: z.string(),
    sessionPolicy: z.string(),
    handoff: z.string().nullable(),
    advice: z.string().nullable(),
    pacing: z.string(),
    asksBeforeNext: z.boolean(),
    // agents null is unknown (an older host sent no plan); critic null inside it is explicitly no critic
    agents: z
      .object({
        exploration: z.string(),
        takesTurns: z.boolean(),
        critic: z.object({ agent: z.string(), model: z.string().nullable() }).nullable()
      })
      .nullable()
      .catch(null),
    race: z.object({ workers: count, waves: count, onStall: z.boolean() }).nullable().catch(null),
    checkpointRecovery: z.string().nullable(),
    limits: z.array(z.string()),
    edited: z.boolean()
  }),
  roles: z.object({
    worker: z.object({ agent: z.string(), model: z.string().nullable() }),
    // null when the host's record predates the field: who else worked is unknown
    otherWorkers: z.boolean().nullable().catch(null),
    judge: z.string().nullable()
  }),
  total: z.object({
    cost,
    assumedMicros: count,
    activeMs: count.nullable(),
    waitingMs: count.nullable()
  }),
  interventions: z.object({
    steerNotes: count,
    limitsLoosened: z.object({ personClient: count, other: count }).nullable(),
    resultChosen: z.object({ checkpoint: count }).nullable()
  }),
  omitted: z.object({
    attempts: count,
    decisions: count,
    checkpoints: count,
    restores: count,
    ownerDecisions: count,
    races: count.catch(0),
    iterations: count
  })
})

/** What is kept of a loop: its totals, and only counts of what it did on the way. */
export const loopSummarySchema = headSchema.extend({
  /** Attempts by how they ended. */
  attempts: z.record(z.string(), count),
  /** Those that went through. Null when the host can't say so of each one. */
  restores: count.nullable(),
  questions: count,
  /** For the questions whose answer has a known time. */
  answerWaitsMs: z.array(count),
  // catch defaults keep summaries stored before these fields readable, as unknowns
  races: z
    .object({
      total: count.nullable(),
      applied: count.nullable(),
      workersStarted: count.nullable()
    })
    .catch({ total: null, applied: null, workersStarted: null }),
  decisions: z.object({ usageLimitWaits: count.nullable() }).catch({ usageLimitWaits: null }),
  attemptWaitingMs: z
    .object({ total: count.nullable(), unknown: count })
    .catch({ total: null, unknown: 0 }),
  checkpointsKept: count.nullable().catch(null)
})
export type LoopSummary = z.infer<typeof loopSummarySchema>

/** The host's `LoopRecord`. */
export const loopRecordSchema = headSchema
  .extend({
    version: z.literal(1),
    attempts: z.array(
      z.object({ disposition: z.string(), waitingMs: count.nullable().catch(null) })
    ),
    restores: z.array(z.object({ state: z.string().nullable() })),
    ownerDecisions: z.array(z.object({ waitedMs: count.nullable() })),
    // older hosts send none of these arrays; the loops then stay unknown here
    races: z
      .array(z.object({ state: z.string().nullable(), workers: count }))
      .nullable()
      .catch(null),
    decisions: z
      .array(z.object({ reason: z.string().nullable() }))
      .nullable()
      .catch(null),
    checkpoints: z
      .array(z.object({ seq: count }))
      .nullable()
      .catch(null)
  })
  .transform(
    ({
      version: _v,
      attempts,
      restores,
      ownerDecisions,
      races,
      decisions,
      checkpoints,
      ...head
    }): LoopSummary => {
      const ends = Map.groupBy(attempts, ({ disposition }) => disposition)
      const isUncertain = head.omitted.restores > 0 || restores.some(({ state }) => state === null)
      const waits = attempts.map(({ waitingMs }) => waitingMs)
      const unknownWaits = waits.filter((value) => value === null).length + head.omitted.attempts
      const hasAllRaces = races !== null && head.omitted.races === 0
      return {
        ...head,
        attempts: Object.fromEntries([...ends].map(([name, found]) => [name, found.length])),
        restores: isUncertain ? null : restores.filter(({ state }) => state === 'applied').length,
        questions: ownerDecisions.length + head.omitted.ownerDecisions,
        answerWaitsMs: ownerDecisions.flatMap(({ waitedMs }) => waitedMs ?? []),
        races: {
          total: races === null ? null : races.length + head.omitted.races,
          applied: hasAllRaces ? races.filter(({ state }) => state === 'applied').length : null,
          workersStarted: hasAllRaces ? races.reduce((sum, { workers }) => sum + workers, 0) : null
        },
        decisions: {
          usageLimitWaits:
            decisions === null || head.omitted.decisions > 0
              ? null
              : decisions.filter(({ reason }) => USAGE_LIMIT_WAITS.has(reason ?? '')).length
        },
        attemptWaitingMs: {
          total:
            unknownWaits > 0 ? null : waits.reduce((sum: number, value) => sum + (value ?? 0), 0),
          unknown: unknownWaits
        },
        checkpointsKept: checkpoints === null ? null : checkpoints.length
      }
    }
  )
