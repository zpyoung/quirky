// Asks the host that owns a stalled chat what a fresh start would carry over, and to do it, the same
// way from every client.

import {
  FreshStartPreviewSchema,
  FreshStartResultSchema,
  type FreshStartPreview,
  type FreshStartResult
} from './fresh-start'
import {
  AGENT_SESSION_FRESH_START_METHOD,
  AGENT_SESSION_FRESH_START_PREVIEW_METHOD
} from './rpc-contract/structured-agent-session-fresh-start-params'
import { structuredAgentSessionPayloadFingerprint } from './structured-agent-session-mutation'

/** `failed`: the host took nothing. `unconfirmed`: it may have done it and didn't say. */
type UnansweredStart = { ok: false; reason: 'failed' | 'unconfirmed' }

/** One press of a confirmation, kept so that asking about it again names the same start. */
export type FreshStartPress = { previewId: string; operationId: string; note?: string }

export type FreshStartCaller = {
  preview: () => Promise<FreshStartPreview | { ok: false; reason: 'failed' }>
  /** The host answers a second press with the chat the first one made. */
  start: (press: FreshStartPress) => Promise<FreshStartResult | UnansweredStart>
  newOperationId: () => string
}

type FreshStartTransport = {
  /** Calls the host that owns the chat, and throws when no answer came back. */
  call: (method: string, params: unknown) => Promise<unknown>
  newOperationId: () => string
}

/** Neither call rejects. Use only against a host advertising
 *  `AGENT_SESSION_FRESH_START_RUNTIME_CAPABILITY`. */
export function freshStartCaller(
  { call, newOperationId }: FreshStartTransport,
  sessionId: string
): FreshStartCaller {
  return {
    newOperationId,
    async preview() {
      const failed = { ok: false, reason: 'failed' } as const
      try {
        const reply = await call(AGENT_SESSION_FRESH_START_PREVIEW_METHOD, { sessionId })
        return FreshStartPreviewSchema.safeParse(reply).data ?? failed
      } catch {
        return failed
      }
    },
    async start({ operationId, ...fields }) {
      const unconfirmed = { ok: false, reason: 'unconfirmed' } as const
      try {
        const reply = await call(AGENT_SESSION_FRESH_START_METHOD, {
          envelope: {
            sessionId,
            clientOperationId: operationId,
            // The preview names what may not have changed; the lease moves as the old agent stops.
            expectedRuntimeFence: null,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: AGENT_SESSION_FRESH_START_METHOD,
              sessionId,
              fields
            })
          },
          ...fields
        })
        return FreshStartResultSchema.safeParse(reply).data ?? unconfirmed
      } catch {
        return unconfirmed
      }
    }
  }
}
