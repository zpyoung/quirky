import { z } from 'zod'
import { hostAnswer } from './host-answer-limit'

/**
 * Stands in for the SDK types of `sessions.chats@1`, `sessions.readOnly@1` and `sessions.limits@1`.
 * Replace it with the SDK import once the SDK has them.
 */
const moment = z
  .string()
  .nullable()
  .transform((text) => {
    const at = Date.parse(text ?? '')
    return Number.isNaN(at) ? null : at
  })

const startAnswer = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('started'),
    sessionId: z.string().min(1),
    model: z.string().nullable(),
    startedAt: moment,
    promptDelivered: z.boolean().optional()
  }),
  z.object({ status: z.literal('refused'), code: z.string(), reason: z.string() })
])
/** The newest turn. A start or continue has its operation ID, and a person's message has none. */
const turn = z.object({
  operationId: z.string().nullable(),
  isComplete: z.boolean(),
  outcome: z.enum(['running', 'completed', 'failed', 'interrupted', 'unknown']),
  finishedAt: moment,
  /** What the agent itself named, which can end in a date. */
  model: z.string().nullable()
})
const readAnswer = z.discriminatedUnion('found', [
  z.object({ found: z.literal(false) }),
  z.object({
    found: z.literal(true),
    state: z.enum(['starting', 'working', 'waiting', 'idle', 'ended', 'unverifiable']),
    startedAt: moment,
    endedAt: moment,
    cost: z.object({
      micros: z.number().nullable(),
      currency: z.string().nullable(),
      quality: z.enum(['reported', 'estimated', 'partial', 'unavailable']),
      isComplete: z.boolean()
    }),
    limits: z
      .object({
        deadlineAt: moment,
        endedBy: z.enum(['cost', 'time', 'app-closed']).nullable()
      })
      .nullable(),
    /** The agent had a tool it shouldn't have, so nothing it said counts. */
    refusal: z.object({ code: z.string(), reason: z.string() }).optional(),
    /** Its prompt never arrived, so no answer will come. */
    undelivered: z.object({ operationId: z.string(), reason: z.string() }).nullish(),
    hasOtherMessages: z.boolean(),
    newestTurn: turn.nullable()
  })
])
const replyAnswer = z.discriminatedUnion('found', [
  z.object({ found: z.literal(false) }),
  z.object({ found: z.literal(true), reply: turn.extend({ text: z.string() }).nullable() })
])
const accessAnswer = z.object({
  isolated: z.boolean(),
  readOnlyTools: z.array(z.string()).nullable(),
  reason: z.string().nullable()
})

export type ChatReading = z.infer<typeof readAnswer>
export type ChatTurn = z.infer<typeof turn>
export type FoundChat = Extract<ChatReading, { found: true }>
type ChatStart = {
  operationId: string
  projectKey: string
  workspaceId: string
  agent: 'claude'
  model: string
  effort: string
  title: string
  prompt: string
  limits: { costMicros?: number; activeMs: number }
  access: 'read-only'
}

/** What `sessions.launch` takes. A longer prompt would be refused. */
export const MAX_PROMPT = 65_536

/** Checks every answer, because these calls are not in the SDK yet. */
export function hostChats(sessions: object) {
  const ask = async <T>(method: string, input: object, answer: z.ZodType<T>): Promise<T> => {
    const call: unknown = Reflect.get(sessions, method)
    if (typeof call !== 'function') {
      throw new Error(`unsupported_contract: sessions.${method}`)
    }
    return answer.parse(await hostAnswer(Promise.resolve(call.call(sessions, input))))
  }
  return {
    startChat: (input: ChatStart) => ask('startChat', input, startAnswer),
    readChat: (input: { projectKey: string; sessionId: string }) =>
      ask('readChat', input, readAnswer),
    readReply: (input: { projectKey: string; sessionId: string }) =>
      ask('readReply', input, replyAnswer),
    accessSupport: (input: { projectKey: string; agent: 'claude' }) =>
      ask('accessSupport', input, accessAnswer)
  }
}
