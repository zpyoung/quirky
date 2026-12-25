// What the extension and Quirky say about tool output that a request leaves out. The extension
// decides what to shorten; Quirky keeps the originals and says which of them it still has.

import { z } from 'zod'
import type { HarnessModuleContract } from './harness-module-contracts'

export const SHORTER_OUTPUT_LIMITS = {
  /** Characters of one original. */
  output: 256 * 1024,
  /** Characters of one line, so that any line fits in an answer. */
  line: 8_000,
  /** Pieces one original may arrive in. */
  parts: 48,
  /** Characters of one answer; it is sent to the model whole. */
  recalled: 16_000,
  /** Outputs one list names. */
  listed: 20
} as const

/** Names one tool call's output within its chat. It grants nothing. */
const operation = z.string().regex(/^[a-f0-9]{16}$/)
/** The SHA-256 of an output's text: a file read twice without a change has one revision. */
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.number().int().nonnegative()
const line = z.number().int().positive()
const path = z.string().min(1).max(4096)

const keptOutput = {
  operation,
  tool: z.enum(['bash', 'read']),
  /** The file a `read` showed. */
  path: path.nullable(),
  revision
}

const recallAnswer = z.discriminatedUnion('state', [
  z.object({
    ...keptOutput,
    state: z.literal('kept'),
    /** The revision a later read of the file showed; null while this is the newest one. */
    supersededBy: revision.nullable(),
    from: line,
    to: count,
    lines: count,
    text: z.string()
  }),
  /** It was kept once. What it said is gone, so nothing else is given in its place. */
  z.object({ ...keptOutput, state: z.literal('expired') }),
  z.object({ state: z.literal('unknown') }),
  z.object({
    state: z.literal('list'),
    outputs: z.array(
      z.object({ ...keptOutput, lines: count, expired: z.boolean(), superseded: z.boolean() })
    )
  })
])

export const SHORTER_OUTPUT_CONTRACT = {
  id: 'shorter-output',
  name: 'Shorter output',
  access: 'write',
  // The tool that reads an original back is added in `before_agent_start`.
  needs: ['request-options', 'extension-tools', 'turn-context'],
  requests: {
    /** Which compacted conversations this build was shown to handle. */
    terms: {
      params: z.object({}),
      result: z.object({ nativeCompaction: z.boolean(), signedCompaction: z.boolean() })
    },
    /** One piece of an original, in order. Nothing is shortened until the last one is `kept`. */
    keep: {
      params: z.object({
        ...keptOutput,
        supersededBy: revision.nullable(),
        part: count,
        parts: z.number().int().positive().max(SHORTER_OUTPUT_LIMITS.parts),
        text: z.string()
      }),
      result: z.object({ kept: z.boolean() })
    },
    /** By operation, or the newest kept read of a file, or that file at one revision. With neither,
     *  it lists what there is. */
    recall: {
      params: z.object({
        operation: operation.optional(),
        path: path.optional(),
        /** The start of a revision is enough. */
        revision: z
          .string()
          .regex(/^[a-f0-9]{8,64}$/)
          .optional(),
        from: line.optional(),
        to: line.optional()
      }),
      result: recallAnswer
    }
  },
  events: {
    'request-shortened': z.object({
      outputs: count,
      characters: count,
      /** The provider refused a shortened request, so this chat process sends everything again. */
      stopped: z.boolean()
    })
  },
  keepLatest: { 'request-shortened': 1 },
  commands: {}
} as const satisfies HarnessModuleContract

export type KeptOutput = Pick<
  z.infer<typeof SHORTER_OUTPUT_CONTRACT.requests.keep.params>,
  'operation' | 'tool' | 'path' | 'revision' | 'supersededBy' | 'text'
>
export type RecallRequest = z.infer<typeof SHORTER_OUTPUT_CONTRACT.requests.recall.params>
export type RecallAnswer = z.infer<typeof recallAnswer>
