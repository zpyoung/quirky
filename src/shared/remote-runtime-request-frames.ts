import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcResponse,
  isKeepaliveFrame
} from './runtime-rpc-envelope'
import {
  RemoteRuntimeClientError,
  type RemoteRuntimePairingStage
} from './remote-runtime-client-error'
import { assertJsonTextStructureWithinLimits } from './json-text-structure-limit'
import type { PairedE2EEAuthReply, PairedE2EEReadyVerdict } from './paired-e2ee-client-handshake'

export const REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 256 * 1024,
  nestingDepth: 64
} as const

export function parseRemoteRuntimeJsonText(content: string): unknown {
  assertJsonTextStructureWithinLimits(content, REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS)
  return JSON.parse(content) as unknown
}

export type ParsedRemoteRuntimeFrame =
  | { type: 'keepalive' }
  | { type: 'response'; response: RuntimeRpcResponse<unknown> }
  | { type: 'error'; error: RemoteRuntimeClientError }

export function remoteRuntimeUnavailableError(
  message = 'Remote Quirky runtime closed the connection.'
): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError('remote_runtime_unavailable', message)
}

export function remoteRuntimeTimeoutError(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(
    'runtime_timeout',
    'Timed out waiting for the remote Quirky runtime to respond.'
  )
}

export function invalidRemoteRuntimeResponseError(message: string): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError('invalid_runtime_response', message)
}

export function remoteRuntimeReadyError(
  verdict: PairedE2EEReadyVerdict
): RemoteRuntimeClientError | null {
  if (verdict === 'accepted') {
    return null
  }
  return invalidRemoteRuntimeResponseError(
    verdict === 'invalid'
      ? 'Remote Quirky runtime returned an invalid E2EE handshake frame.'
      : 'Remote Quirky runtime returned an unexpected E2EE handshake frame.'
  )
}

export const REMOTE_RUNTIME_E2EE_V2_REQUIRED_MESSAGE =
  'Remote Quirky runtime requires E2EE v2 for this device and refused this connection before running anything. Quirky will use E2EE v2 for the next connection to this host.'

export type RemoteRuntimeRejectedAuthReply = Extract<PairedE2EEAuthReply, { kind: 'rejected' }>

/**
 * A host's sealed refusal of the pairing token. A sealed `e2ee_v2_required` is the host's own
 * statement that this device already spoke v2 with it, not a revoked token: it is transient (the
 * handshake latches the host, so the next dial uses v2) and must not start re-pairing.
 */
export function remoteRuntimeRejectedAuthError(
  reply: RemoteRuntimeRejectedAuthReply,
  details?: { pairingStage?: RemoteRuntimePairingStage }
): RemoteRuntimeClientError {
  if (reply.errorCode === 'e2ee_v2_required') {
    return new RemoteRuntimeClientError(
      'remote_runtime_unavailable',
      REMOTE_RUNTIME_E2EE_V2_REQUIRED_MESSAGE
    )
  }
  const code = reply.errorCode === 'unauthorized' ? 'unauthorized' : 'invalid_runtime_response'
  return new RemoteRuntimeClientError(code, 'Remote Quirky runtime rejected the pairing token.', {
    pairingStage: details?.pairingStage
  })
}

export function remoteRuntimeAuthReplyError(
  reply: PairedE2EEAuthReply
): RemoteRuntimeClientError | null {
  if (reply.kind === 'authenticated') {
    return null
  }
  if (reply.kind === 'invalid') {
    return invalidRemoteRuntimeResponseError(
      'Remote Quirky runtime returned an invalid E2EE auth frame.'
    )
  }
  return remoteRuntimeRejectedAuthError(reply)
}

export function parseRemoteRuntimeRpcFrame(plaintext: string): ParsedRemoteRuntimeFrame {
  let raw: unknown
  try {
    raw = parseRemoteRuntimeJsonText(plaintext)
  } catch {
    return {
      type: 'error',
      error: invalidRemoteRuntimeResponseError(
        'Remote Quirky runtime returned an invalid response frame.'
      )
    }
  }
  if (isKeepaliveFrame(raw)) {
    return { type: 'keepalive' }
  }
  const parsed = RuntimeRpcEnvelopeSchema.safeParse(raw)
  if (!parsed.success || '_keepalive' in parsed.data) {
    return {
      type: 'error',
      error: invalidRemoteRuntimeResponseError(
        'Remote Quirky runtime returned an invalid response frame.'
      )
    }
  }
  return { type: 'response', response: parsed.data as RuntimeRpcResponse<unknown> }
}
