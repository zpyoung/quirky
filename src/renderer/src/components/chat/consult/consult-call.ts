import { toast } from 'sonner'
import { CONSULT_REFUSAL_REASONS } from '../../../../../shared/rpc-contract/consult-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/structured-agent-session-mutation'
import { structuredSessionOperationId } from '@/components/native-chat/structured-agent-session-operation-id'
import { translate } from '@/i18n/i18n'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'

/** Why the host refused a consult call, in the owner's words; the host's own detail otherwise. */
export function consultRefusalText(code: string, detail: string): string {
  const reason = CONSULT_REFUSAL_REASONS.find((known) => known === code)
  switch (reason) {
    case 'peer-unknown':
      return translate('components.chat.consult.refusedPeerUnknown', 'No saved peer has that name.')
    case 'peer-unavailable':
      return translate(
        'components.chat.consult.refusedPeerUnavailable',
        "That peer's harness isn't available on this host."
      )
    case 'peer-ineligible':
      return translate(
        'components.chat.consult.refusedPeerIneligible',
        "That harness can't be a peer: Quirky can't keep it read-only."
      )
    case 'caller-is-peer':
      return translate('components.chat.consult.refusedCallerIsPeer', "Peers can't start consults.")
    case 'not-found':
      return translate(
        'components.chat.consult.refusedNotFound',
        'That consult or debate is no longer on this host.'
      )
    case 'conflict':
      return translate(
        'components.chat.consult.refusedConflict',
        'That changed in the meantime. Try again.'
      )
    case 'unavailable':
    case undefined:
      return detail !== ''
        ? detail
        : translate(
            'components.chat.consult.refusedUnavailable',
            "Couldn't reach consults on this host."
          )
  }
}

/**
 * One owner consult call, fenced and idempotent like any structured-session write. Consult methods
 * answer with their result and refuse by throwing, so the result is taken as is. A refusal or a
 * chat with no runtime yet is shown as a toast, and the call reports null.
 */
export async function callConsult<T>(input: {
  target: RuntimeClientTarget
  sessionId: string
  fence: number | null
  method: string
  fields: Record<string, unknown>
}): Promise<T | null> {
  const { target, sessionId, fence, method, fields } = input
  if (fence === null) {
    toast.error(
      translate(
        'components.chat.consult.notStarted',
        'This chat is still starting. Try again once it has opened.'
      )
    )
    return null
  }
  try {
    return await callStructuredAgentSession<T>(target, method, {
      envelope: {
        sessionId,
        clientOperationId: structuredSessionOperationId(),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
      },
      ...fields
    })
  } catch (error) {
    toast.error(
      error instanceof RuntimeRpcCallError
        ? consultRefusalText(error.code, error.message)
        : consultRefusalText('', error instanceof Error ? error.message : '')
    )
    return null
  }
}
