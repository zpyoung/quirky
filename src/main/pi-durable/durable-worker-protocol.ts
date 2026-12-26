import { z } from 'zod'

// What the plugin's worker writes, one JSON object a line. Unknown fields are dropped and unknown
// events ignored, so a newer worker can say more than this host reads.

const rowId = z.number().int().nonnegative()

const chatEventSchema = z.discriminatedUnion('kind', [
  /** The run now in progress, named by its first entry, and the messages it has taken so far. */
  z.object({ kind: z.literal('run'), run: rowId, requests: z.array(z.string()) }),
  /** `text` is the whole answer so far, not what was added. */
  z.object({
    kind: z.literal('answer'),
    answer: rowId,
    text: z.string(),
    done: z.boolean(),
    /** All one attempt got to before it broke off; the next writes the answer again from its start. */
    cut: z.boolean().optional()
  }),
  z.object({
    kind: z.literal('tool'),
    tool: rowId,
    name: z.string(),
    input: z.unknown(),
    state: z.enum(['running', 'completed', 'failed']),
    output: z.string().optional()
  }),
  z.object({ kind: z.literal('retry'), attempt: z.number() }),
  z.object({
    kind: z.literal('run-ended'),
    run: rowId,
    /** Why the run left its messages without an answer; null when it answered them. */
    reason: z.string().nullable(),
    detail: z.string().optional()
  }),
  /** A Stop took this message back before any run reached it. */
  z.object({ kind: z.literal('withdrawn'), request: z.string() })
])

export type PiDurableChatEvent = z.infer<typeof chatEventSchema>

const unprovenEditSchema = z.object({ taskId: z.string(), operation: z.string() })
export type PiDurableUnprovenEdit = z.infer<typeof unprovenEditSchema>

const chatFrameSchema = z.object({
  type: z.literal('chat'),
  /** The last saved entry this frame covers; the host acknowledges it once its journal has it. */
  cursor: rowId,
  events: z.array(z.unknown()).transform((events) =>
    events.flatMap((event): PiDurableChatEvent[] => {
      const parsed = chatEventSchema.safeParse(event)
      return parsed.success ? [parsed.data] : []
    })
  ),
  /** More saved entries follow, so the run named last may already be over. */
  more: z.boolean().optional()
})
export type PiDurableChatFrame = z.infer<typeof chatFrameSchema>

/** Asked before every request to an approved model; nothing is sent until the host answers. */
const modelRequestSchema = z.object({
  type: z.literal('model-request'),
  call: z.string(),
  provider: z.string(),
  model: z.string(),
  effort: z.string().optional(),
  kind: z.enum(['turn', 'compaction', 'delegate']),
  /** The messages the run that needs it is answering. */
  requests: z.array(z.string())
})
export type PiDurableModelRequest = z.infer<typeof modelRequestSchema>

/** A scoped tool the worker asks this host to run in the chat's workspace; answered by `tool-answer`. */
const toolRequestSchema = z.object({
  type: z.literal('tool-request'),
  call: z.string(),
  kind: z.enum(['read', 'write', 'receipt', 'verify', 'admit-child']),
  taskId: z.string().optional(),
  operationId: z.string().optional(),
  path: z.string().optional(),
  content: z.string().optional(),
  expectedDigest: z.string().nullable().optional(),
  inputDigest: z.string().optional(),
  requestKey: z.string().optional(),
  correctionsSpent: z.number().int().nonnegative().optional(),
  detached: z.boolean().optional()
})
export type PiDurableToolRequest = {
  type: 'tool-request'
  call: string
  kind: 'read' | 'write' | 'receipt' | 'verify' | 'admit-child'
  taskId?: string
  operationId?: string
  path?: string
  content?: string
  expectedDigest?: string | null
  inputDigest?: string
  requestKey?: string
  correctionsSpent?: number
  detached?: boolean
}

/** A write parked for the owner; the host opens its card and answers through `tool-approval`. */
const approvalNeededSchema = z.object({
  type: z.literal('approval-needed'),
  taskId: z.string(),
  path: z.string(),
  digest: z.string(),
  bytes: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative()
})
export type PiDurableApprovalNeeded = {
  type: 'approval-needed'
  taskId: string
  path: string
  digest: string
  bytes: number
  expiresAt: number
}

/**
 * A child conversation a tool started, as its own frame: derived projection stays outside the
 * committed chat events, so an older host drops this frame whole instead of rejecting the chat.
 */
const childStateSchema = z.object({
  type: z.literal('child-state'),
  child: z.string(),
  parent: z.string(),
  state: z.enum(['running', 'waiting', 'completed', 'failed', 'cancelled']),
  detached: z.boolean()
})
export type PiDurableChildState = {
  type: 'child-state'
  child: string
  parent: string
  state: 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'
  detached: boolean
}

const errorSchema = z.object({
  name: z.string(),
  message: z.string(),
  /** `storage`: the disk failed it, so starting again changes nothing until a person looks. */
  code: z.string().optional()
})

/** Whether the session needs a process: now, from a time on or for a signal, or not at all. */
export const piDurableScheduleSchema = z.object({
  state: z.enum(['active', 'waiting', 'idle']),
  at: z.number().optional()
})
export type PiDurableSchedule = z.infer<typeof piDurableScheduleSchema>

const frameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    worker: z.string(),
    library: z.string(),
    /** Which claim on the session this worker writes under; absent from one that makes none. */
    generation: z.number().optional()
  }),
  piDurableScheduleSchema.extend({ type: z.literal('schedule') }),
  z.object({ type: z.literal('refused'), error: errorSchema }),
  z.object({ type: z.literal('failed'), error: errorSchema }),
  chatFrameSchema,
  z.object({ type: z.literal('unproven-edits'), edits: z.array(unprovenEditSchema) }),
  modelRequestSchema,
  toolRequestSchema,
  approvalNeededSchema,
  childStateSchema
])
export type PiDurableFrame = z.infer<typeof frameSchema>

const KNOWN_FRAMES = new Set([
  'ready',
  'schedule',
  'refused',
  'failed',
  'chat',
  'unproven-edits',
  'model-request',
  'tool-request',
  'approval-needed',
  'child-state'
])

/** Null for a kind of frame this host does not know; throws on a known one it can't read. */
export function readPiDurableFrame(frame: { type: string }): PiDurableFrame | null {
  return KNOWN_FRAMES.has(frame.type) ? frameSchema.parse(frame) : null
}

export const piDurableSubmitReplySchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('saved') }),
  z.object({ outcome: z.literal('conflict') })
])

export const piDurableReceiptsSchema = z.object({
  type: z.literal('receipts'),
  /** The host's id for a message, the ids the library gave it, and how far it got. A worker from
   *  before these were read names only the first two. */
  receipts: z.array(
    z.object({
      requestId: z.string(),
      submission: z.string(),
      conversation: z.string().optional(),
      task: z.string().optional(),
      status: z.enum(['queued', 'placed', 'done', 'unanswered']).optional().catch(undefined)
    })
  ),
  /** The last saved entry this host's journal had; a replay starts after it. */
  position: z.number().optional()
})
