// Asks the host that owns the files to preview and to do an undo, the same way from every client.

import type { z } from 'zod'
import { agentSessionRefusalOperationState } from './agent-session-refusal-retry'
import { isAgentSessionWireRefusalCode } from './agent-session-wire-refusals'
import {
  AGENT_SESSION_TURN_UNDO_METHOD,
  AGENT_SESSION_TURN_UNDO_PREVIEW_METHOD
} from './rpc-contract/structured-agent-session-turn-undo-params'
import { structuredAgentSessionPayloadFingerprint } from './structured-agent-session-mutation'
import {
  TurnUndoPreviewSchema,
  TurnUndoResultSchema,
  type TurnUndoPreview,
  type TurnUndoResult
} from './turn-undo'

/** `failed`: the host took nothing. `unconfirmed`: it may have done it and didn't say. */
export type UnansweredTurnReply = { ok: false; reason: 'failed' | 'unconfirmed' }

/** One press of a confirmation, kept so that asking about it again names the same undo. */
export type TurnUndoPress = { previewId: string; operationId: string }

export type TurnUndoCaller = {
  /** What undoing Pi's edits in the turn, or only in `paths`, would do to each file. */
  preview: (
    turnId: string,
    paths?: string[]
  ) => Promise<TurnUndoPreview | { ok: false; reason: 'failed' }>
  /** Does what a preview showed. The same press never undoes twice: the host answers a second one
   *  with what the first did. */
  undo: (turnId: string, press: TurnUndoPress) => Promise<TurnUndoResult | UnansweredTurnReply>
  newOperationId: () => string
}

export type TurnUndoTransport = {
  /** Calls the host that owns the chat, and throws when no answer came back. */
  call: (method: string, params: unknown) => Promise<unknown>
  readFence: () => Promise<number | null>
  newOperationId: () => string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** A revert's or an undo's answer. One this client can't read may still have changed files, so it
 *  counts as unconfirmed rather than failed. */
export function readTurnReply<TResult>(
  reply: unknown,
  schema: z.ZodType<TResult>
): TResult | UnansweredTurnReply {
  const unconfirmed = { ok: false, reason: 'unconfirmed' } as const
  if (!isRecord(reply)) {
    return unconfirmed
  }
  if (reply.ok === false && isRecord(reply.refusal)) {
    const { code } = reply.refusal
    return isAgentSessionWireRefusalCode(code) &&
      agentSessionRefusalOperationState(code) === 'unknown'
      ? unconfirmed
      : { ok: false, reason: 'failed' }
  }
  return schema.safeParse('value' in reply ? reply.value : reply).data ?? unconfirmed
}

/** Neither call rejects. Use only against a host advertising
 *  `AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY`. */
export function turnUndoCaller(
  { call, readFence, newOperationId }: TurnUndoTransport,
  sessionId: string
): TurnUndoCaller {
  return {
    newOperationId,
    async preview(turnId, paths) {
      const failed = { ok: false, reason: 'failed' } as const
      try {
        const reply = await call(AGENT_SESSION_TURN_UNDO_PREVIEW_METHOD, {
          sessionId,
          turnId,
          ...(paths ? { paths } : {})
        })
        return TurnUndoPreviewSchema.safeParse(reply).data ?? failed
      } catch {
        return failed
      }
    },
    async undo(turnId, { previewId, operationId }) {
      const fields = { turnId, previewId }
      let submitted = false
      try {
        const fence = await readFence()
        if (fence === null) {
          return { ok: false, reason: 'failed' }
        }
        submitted = true
        const reply = await call(AGENT_SESSION_TURN_UNDO_METHOD, {
          envelope: {
            sessionId,
            clientOperationId: operationId,
            expectedRuntimeFence: fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: AGENT_SESSION_TURN_UNDO_METHOD,
              sessionId,
              fields
            })
          },
          ...fields
        })
        return readTurnReply(reply, TurnUndoResultSchema)
      } catch {
        return { ok: false, reason: submitted ? 'unconfirmed' : 'failed' }
      }
    }
  }
}
