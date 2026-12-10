import { parsePairingCode } from '../../shared/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../shared/paired-runtime-connection'
import { exchangeRemotePairingTicket } from '../../shared/remote-pairing-ticket-exchange'
import { sendRemoteRuntimeRequest } from '../../shared/remote-runtime-client'
import { RemoteRuntimeClientError } from '../../shared/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../../shared/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { RuntimeClientError } from './types'

// `environment add` works offline; a short probe keeps an unreachable host from stalling it.
const STATUS_PROBE_TIMEOUT_MS = 5_000

function pairingCodeRefused(): RuntimeClientError {
  return new RuntimeClientError(
    'unauthorized',
    'The host refused this pairing code. It may have expired or already been used by another device. Show a new pairing code on the host (`quirky pair`, or Settings in Quirky) and run `quirky environment add` again.'
  )
}

/** Best effort: the pairing code to save, exchanged for a token only this machine holds when the host supports it. */
export async function exchangeCliPairingCode(
  pairingCode: string,
  send: typeof sendRemoteRuntimeRequest = sendRemoteRuntimeRequest
): Promise<string> {
  const offer = parsePairingCode(pairingCode)
  if (!offer) {
    return pairingCode
  }
  let status: RuntimeRpcResponse<RuntimeStatus>
  try {
    status = await send<RuntimeStatus>(
      pairedRuntimeConnectionFromOffer(offer),
      'status.get',
      undefined,
      STATUS_PROBE_TIMEOUT_MS
    )
  } catch (error) {
    // A reachable host that refuses the code: saving it would only fail later.
    if (error instanceof RemoteRuntimeClientError && error.code === 'unauthorized') {
      throw pairingCodeRefused()
    }
    return pairingCode
  }
  if (!status.ok) {
    if (status.error.code === 'unauthorized') {
      throw pairingCodeRefused()
    }
    return pairingCode
  }
  return exchangeRemotePairingTicket({
    pairingCode,
    offer,
    hostCapabilities: status.result.capabilities,
    send
  })
}
