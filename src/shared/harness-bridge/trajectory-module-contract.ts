// What the extension's trajectory module says to the host. Both messages are requests: a report is
// stored before anything looks at it, which consent to collect must come before.

import { z } from 'zod'

export const TRAJECTORY_FACT_BATCH = 32

export const TRAJECTORY_TOOL_ERROR_CLASSES = [
  'blocked',
  'invalid_input',
  'unknown_tool',
  'nonzero_exit',
  'timeout',
  'cancelled',
  'not_found',
  'permission_denied',
  'other'
] as const

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const reason = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)
const unknown = z.strictObject({ unknown: reason })
const count = z.number().int().nonnegative()

/** One observation. The host turns it into a trajectory event, which its body is checked as. */
export const trajectoryFactSchema = z.strictObject({
  /** Names the fact within its Pi session, the same however often it is sent. */
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,255}$/),
  revision: z.number().int().positive(),
  sequence: z.number().int().positive(),
  observedAt: z.iso.datetime(),
  /** The agent run it belongs to, or null outside any run. */
  run: z.number().int().positive().nullable(),
  branch: z.union([token, unknown]),
  actor: z.enum(['agent', 'unknown']),
  span: token,
  parentSpan: z.union([token, z.null(), unknown]),
  missing: z.array(reason).max(16),
  body: z.record(z.string(), z.unknown()),
  /** What a tool call's event has no field for. */
  tool: z
    .strictObject({
      input: z.union([z.string().regex(/^[0-9a-f]{64}$/), unknown]).optional(),
      errorClass: z.enum(TRAJECTORY_TOOL_ERROR_CLASSES).optional()
    })
    .optional()
})

const closed = z.strictObject({ open: z.literal(false) })

export const TRAJECTORY_CONTRACT = {
  id: 'trajectory',
  name: 'Activity trace',
  access: 'read',
  needs: ['turn-settlement', 'tool-trace'],
  requests: {
    collection: {
      params: z.strictObject({}),
      result: z.union([
        closed,
        z.strictObject({
          open: z.literal(true),
          fingerprintKey: z.string().min(32).max(256),
          contextVersion: z.number().int().positive().optional()
        })
      ])
    },
    capture: {
      params: z.strictObject({
        /** Changes when the extension's sequence starts again. */
        epoch: token,
        /** Which fingerprint key the facts were made with; the host refuses any but the current. */
        key: z.string().regex(/^[0-9a-f]{24}$/),
        lost: count,
        facts: z.array(trajectoryFactSchema).max(TRAJECTORY_FACT_BATCH)
      }),
      /** `lost` is every fact of this chat process that reached nobody. */
      result: z.union([closed, z.strictObject({ open: z.literal(true), lost: count })])
    }
  },
  events: {},
  commands: {}
} as const

export type TrajectoryFact = z.infer<typeof trajectoryFactSchema>
