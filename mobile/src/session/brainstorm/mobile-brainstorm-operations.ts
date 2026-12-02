import { z } from 'zod'
import type { BrainstormAnswer } from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import { BrainstormRefusal } from '../../../../src/shared/rpc-contract/agent-session-brainstorm-params'
import type { AgentSessionHistoryResult } from '../../../../src/shared/agent-session-wire'
import { structuredAgentSessionPayloadFingerprint } from '../../../../src/shared/structured-agent-session-mutation'
import type { RpcClient } from '../../transport/rpc-client'
import { callAgentSession } from '../mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../structured-session-operation-id'

export type MobileBrainstormResult = { ok: true } | { ok: false; message: string }

export type MobileBrainstormMock = { html: string; screens: unknown }

/** What the phone asks of the host for one chat's brainstorm. Every call is bound to that chat. */
export type MobileBrainstormActions = {
  submit: (stepId: string, answer: BrainstormAnswer) => Promise<MobileBrainstormResult>
  confirmEdit: (stepId: string, decision: 'confirm' | 'cancel') => Promise<MobileBrainstormResult>
  draft: (stepId: string, draft: unknown) => Promise<MobileBrainstormResult>
  readDraft: (stepId: string) => Promise<unknown>
  comment: (blockId: string, text: string, threadId?: string) => Promise<MobileBrainstormResult>
  change: (decisionId: string, to?: string, note?: string) => Promise<MobileBrainstormResult>
  continueWithoutRest: () => Promise<MobileBrainstormResult>
  remind: () => Promise<MobileBrainstormResult>
  resume: () => Promise<MobileBrainstormResult>
  readMock: (version: number) => Promise<MobileBrainstormMock | null>
}

const REFUSAL_TEXT: Record<string, string> = {
  'stale-step': 'That step was already answered or replaced.',
  'not-open': 'That step is no longer open.',
  'no-brainstorm': 'This chat has no brainstorm in progress.',
  'already-active': 'A brainstorm is already running in this chat.',
  unwritable: 'The host cannot save the brainstorm right now.',
  'no-workspace': 'This chat has no workspace to brainstorm in.',
  'step-open': 'Answer the open step first.',
  'invalid-step': 'The host refused that step.',
  'bad-path': 'The host refused that file.'
}

const UNREACHABLE = 'Could not reach the host.'

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : UNREACHABLE
}

/** A host's refusal is a reply whose `ok` is false, or an error the call throws. */
function refusalMessage(reply: unknown): string | null {
  if (typeof reply !== 'object' || reply === null || !('ok' in reply) || reply.ok !== false) {
    return null
  }
  const refusal = BrainstormRefusal.safeParse(reply)
  const reason = refusal.success ? refusal.data.reason : undefined
  const detail = refusal.success ? refusal.data.error : undefined
  return (reason ? REFUSAL_TEXT[reason] : undefined) ?? detail ?? 'The host refused that.'
}

async function readFence(client: RpcClient, sessionId: string): Promise<number | null> {
  const history = await callAgentSession<AgentSessionHistoryResult>(
    client,
    'agentSession.history',
    { sessionId, direction: 'tail', limit: 1 }
  )
  const fence = history.ok ? history.page.fence : (history.fence ?? history.page.fence)
  return typeof fence === 'number' && fence > 0 ? fence : null
}

const DraftReply = z.looseObject({ draft: z.unknown().optional() })
const MockReply = z.looseObject({ html: z.string(), screens: z.unknown().optional() })

export function createMobileBrainstormActions(source: {
  client: RpcClient
  sessionId: string
}): MobileBrainstormActions {
  const { client, sessionId } = source
  const method = (name: string) => `agentSession.brainstorm.${name}`

  const mutate = async (
    name: string,
    fields: Record<string, unknown>
  ): Promise<MobileBrainstormResult> => {
    try {
      const fence = await readFence(client, sessionId)
      if (fence === null) {
        return { ok: false, message: UNREACHABLE }
      }
      const reply = await callAgentSession<unknown>(client, method(name), {
        envelope: {
          sessionId,
          clientOperationId: structuredSessionOperationId(),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: method(name),
            sessionId,
            fields
          })
        },
        ...fields
      })
      const refused = refusalMessage(reply)
      return refused === null ? { ok: true } : { ok: false, message: refused }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  }

  return {
    submit: (stepId, answer) => mutate('submit', { stepId, answer }),
    confirmEdit: (stepId, decision) => mutate('confirmEdit', { stepId, decision }),
    draft: (stepId, draft) => mutate('draft', { stepId, draft }),
    readDraft: async (stepId) => {
      try {
        const reply = DraftReply.safeParse(
          await callAgentSession<unknown>(client, method('readDraft'), { sessionId, stepId })
        )
        return reply.success ? (reply.data.draft ?? null) : null
      } catch {
        return null
      }
    },
    comment: (blockId, text, threadId) =>
      mutate('comment', { blockId, text, ...(threadId ? { threadId } : {}) }),
    change: (decisionId, to, note) =>
      mutate('change', { decisionId, ...(to ? { to } : {}), ...(note ? { note } : {}) }),
    continueWithoutRest: () => mutate('continue', {}),
    remind: () => mutate('remind', {}),
    resume: () => mutate('resume', {}),
    readMock: async (version) => {
      try {
        const reply = MockReply.safeParse(
          await callAgentSession<unknown>(client, method('readMock'), { sessionId, version })
        )
        return reply.success ? { html: reply.data.html, screens: reply.data.screens } : null
      } catch {
        return null
      }
    }
  }
}
