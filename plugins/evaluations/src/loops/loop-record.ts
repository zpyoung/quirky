import { z } from 'zod'

const count = z.number().int().nonnegative()
const cost = z.object({
  micros: count.nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})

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
    checkpointRecovery: z.string().nullable(),
    limits: z.array(z.string()),
    edited: z.boolean()
  }),
  roles: z.object({
    worker: z.object({ agent: z.string(), model: z.string().nullable() }),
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
  answerWaitsMs: z.array(count)
})
export type LoopSummary = z.infer<typeof loopSummarySchema>

/** The host's `LoopRecord`. */
export const loopRecordSchema = headSchema
  .extend({
    version: z.literal(1),
    attempts: z.array(z.object({ disposition: z.string() })),
    restores: z.array(z.object({ state: z.string().nullable() })),
    ownerDecisions: z.array(z.object({ waitedMs: count.nullable() }))
  })
  .transform(({ version: _version, attempts, restores, ownerDecisions, ...head }): LoopSummary => {
    const ends = Map.groupBy(attempts, ({ disposition }) => disposition)
    const isUncertain = head.omitted.restores > 0 || restores.some(({ state }) => state === null)
    return {
      ...head,
      attempts: Object.fromEntries([...ends].map(([name, found]) => [name, found.length])),
      restores: isUncertain ? null : restores.filter(({ state }) => state === 'applied').length,
      questions: ownerDecisions.length + head.omitted.ownerDecisions,
      answerWaitsMs: ownerDecisions.flatMap(({ waitedMs }) => waitedMs ?? [])
    }
  })
