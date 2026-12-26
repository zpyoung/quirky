// What the extension's trajectory-history module says to the host (FAB-72/74): read-only
// progress, cost, similar-run, recovery and comparison requests. Every result is bounded and
// versioned; unavailable is its own answer, never an empty success. The host derives scope
// from the calling chat on each request: no session, project or host field is accepted here.

import { z } from 'zod'

const count = z.number().int().nonnegative()
const amount = z.number().finite().nonnegative().nullable()
const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
const opaque = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const shortText = z.string().max(512)
const textList = z.array(shortText).max(16)

const liveContext = z.object({
  windowTokens: amount,
  usedTokens: amount,
  cacheReadTokens: amount,
  cacheWriteTokens: amount
})

const liveSpend = z.object({
  usd: amount,
  unpricedMessages: z.boolean()
})

const liveSummary = z.object({
  version: z.literal(1),
  capturedAt: count,
  objective: count,
  coverage: z.object({
    complete: z.boolean(),
    gaps: z.array(shortText).max(16),
    ending: z.string().max(32)
  }),
  totals: z.object({
    calls: count,
    failed: count,
    recovered: count,
    redundant: count
  }),
  attempts: z
    .array(
      z.object({
        label: shortText,
        calls: count,
        failed: count,
        succeeded: count,
        unknown: count,
        lastAt: amount,
        lastMeaningfulChangeAt: amount
      })
    )
    .max(16),
  findings: z
    .array(
      z.object({
        pattern: z.string().max(64),
        status: z.enum(['open', 'recovered']),
        confidence: z.enum(['high', 'medium', 'low']),
        reason: shortText,
        evidence: textList,
        evidenceEvents: z
          .array(
            z.object({
              id: z.string().max(128),
              actor: z.string().max(32),
              kind: z.string().max(32),
              outcome: z.string().max(32),
              at: amount
            })
          )
          .max(6),
        evidenceTotal: count,
        attempts: textList,
        count
      })
    )
    .max(16),
  context: liveContext,
  spend: liveSpend
})

const unavailable = z.object({
  kind: z.literal('unavailable'),
  reason: z.string().min(1).max(64)
})

const spendGroup = z.object({
  currency: z.string().max(16),
  quality: z.string().max(32),
  micros: z.string().regex(/^\d{1,32}$/),
  requests: count
})

const attemptRef = z.object({
  project: opaque,
  host: opaque,
  run: opaque,
  attempt: opaque
})

const similarMatch = z.object({
  ref: attemptRef,
  score: z.number().int(),
  explanations: textList,
  mismatches: textList,
  recovery: z
    .enum(['verified', 'confounded', 'failed-intervention', 'unverified', 'no-intervention'])
    .nullable(),
  failureTools: textList,
  spend: z.array(spendGroup).max(8)
})

const similarResult = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    matches: z.array(similarMatch).max(50),
    searchedAttempts: count,
    eligibleAttempts: count,
    dedupedAttempts: count,
    insufficientEvidence: z.boolean()
  }),
  unavailable
])

const costResult = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    source: z.enum(['live', 'history']),
    usd: amount,
    unpricedMessages: z.boolean(),
    context: liveContext.nullable(),
    tokens: z
      .object({
        input: amount,
        output: amount,
        cacheRead: amount,
        cacheWrite: amount
      })
      .nullable()
  }),
  unavailable
])

const runAttempt = z.strictObject({ run: opaque, attempt: opaque })

const compareResult = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    method: z.literal('bounded-alignment'),
    commonSteps: count,
    firstDivergence: z.object({
      leftIndex: z.number().int().nullable(),
      rightIndex: z.number().int().nullable(),
      leftKey: z.string().max(128).nullable(),
      rightKey: z.string().max(128).nullable()
    }),
    leftOnly: z.object({ keys: z.array(z.string().max(128)).max(50), total: count }),
    rightOnly: z.object({ keys: z.array(z.string().max(128)).max(50), total: count }),
    spend: z.object({
      left: z.array(spendGroup).max(8),
      right: z.array(spendGroup).max(8),
      sharedPrefixSteps: count,
      combined: z.array(spendGroup).max(8)
    }),
    coverage: z.object({
      gaps: z.array(shortText).max(32),
      leftGaps: z.array(shortText).max(32),
      rightGaps: z.array(shortText).max(32)
    })
  }),
  unavailable
])

const timelineResult = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    attempts: z
      .array(
        z.object({
          ref: attemptRef,
          outcome: z.string().max(32).nullable(),
          steps: count,
          startedAt: z.string().max(64).nullable(),
          spend: z.array(spendGroup).max(8)
        })
      )
      .max(50),
    totalAttempts: count,
    cursor: z.string().max(512).nullable(),
    more: z.boolean(),
    coverageGaps: z.array(shortText).max(32)
  }),
  unavailable
])

const cohortResult = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    groupBy: z.enum(['tool', 'attemptOutcome', 'model', 'actor', 'stepType']),
    groups: z
      .array(
        z.object({
          key: z.string().max(128).nullable(),
          attempts: count,
          calls: count,
          failures: count
        })
      )
      .max(50),
    totalAttempts: count,
    totalCalls: count
  }),
  unavailable
])

const similarParams = z.strictObject({
  failureTool: token.optional(),
  component: opaque.optional(),
  objectiveRevision: opaque.optional(),
  limit: z.number().int().min(1).max(50).optional()
})

export const TRAJECTORY_HISTORY_CONTRACT = {
  id: 'trajectory-history',
  name: 'Trajectory history',
  access: 'read',
  needs: ['extension-tools'],
  requests: {
    progress: {
      params: z.strictObject({}),
      result: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('summary'), summary: liveSummary }),
        unavailable
      ])
    },
    cost: {
      params: z.strictObject({}),
      result: costResult
    },
    similar: {
      params: similarParams,
      result: similarResult
    },
    recoveries: {
      params: similarParams,
      result: similarResult
    },
    compare: {
      params: z.strictObject({ left: runAttempt, right: runAttempt }),
      result: compareResult
    },
    timeline: {
      params: z.strictObject({
        limit: z.number().int().min(1).max(50).optional(),
        cursor: z.string().min(1).max(512).optional()
      }),
      result: timelineResult
    },
    cohort: {
      params: z.strictObject({
        groupBy: z.enum(['tool', 'attemptOutcome', 'model', 'actor', 'stepType'])
      }),
      result: cohortResult
    }
  },
  events: {},
  commands: {}
} as const
