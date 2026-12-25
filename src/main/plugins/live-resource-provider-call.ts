import type {
  ResourceDerivationRequest,
  ResourceProviderRequest
} from '../../packages/plugin-sdk/live-resources'
import {
  checkLiveResourceGrant,
  unavailable,
  type LiveResourceGrant,
  type LiveResourcePorts,
  type LiveResourceUnavailable
} from './live-resource-grants'

/** Logged without the provider's message, which could quote records the reader may not see. */
export function refuseProvider(
  { address }: LiveResourceGrant,
  reason: string
): LiveResourceUnavailable {
  console.warn(
    `[plugin-live-resources] ${address.provider} could not serve ${address.type}: ${reason}`
  )
  return unavailable('provider_failed')
}

/** Runs a provider's handler for one reader. The grant is checked again before and after it. */
export async function askProvider(
  grant: LiveResourceGrant,
  request: ResourceProviderRequest | ResourceDerivationRequest,
  ports: LiveResourcePorts,
  checkCaller: () => void = () => {}
): Promise<{ answer: unknown } | LiveResourceUnavailable> {
  const { reader, provider, address, handler } = grant
  const check = () => {
    checkCaller()
    checkLiveResourceGrant(grant, ports)
  }
  if (!ports.ensure) {
    throw new Error('scope_denied')
  }
  let answer: unknown
  try {
    const worker = await ports.ensure(provider)
    check()
    answer = await worker.invokeCommand(handler, request, {
      kind: 'plugin',
      subject: reader.pluginKey,
      projectKeys: [address.projectKey]
    })
  } catch {
    check()
    return refuseProvider(grant, 'handler_failed')
  }
  check()
  return { answer }
}
