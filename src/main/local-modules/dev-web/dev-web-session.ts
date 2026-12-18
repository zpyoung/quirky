import type { DevWebHostPairing } from '../../../shared/local-modules/dev-web'

export type DevWebSessionRequest = {
  hostId: string
  hostCapabilities: readonly string[]
  requiredCapabilities: readonly string[]
}

export type DevWebSessionDecision =
  | { ok: true; hostPairing: DevWebHostPairing }
  | { ok: false; reason: string; missing: string[] }

/**
 * Decides whether the chosen host can back one developer web session. A refusal names the missing
 * capabilities and affects only this session; the host and other sessions are untouched.
 */
export function createDevWebSession(request: DevWebSessionRequest): DevWebSessionDecision {
  const offered = new Set(request.hostCapabilities)
  const missing = request.requiredCapabilities.filter((capability) => !offered.has(capability))
  if (missing.length > 0) {
    return {
      ok: false,
      missing,
      reason: `Host ${request.hostId} lacks ${missing.join(', ')}; pick a newer host or keep the stock web client.`
    }
  }
  return {
    ok: true,
    hostPairing: { hostId: request.hostId, capabilities: [...request.hostCapabilities] }
  }
}
