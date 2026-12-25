// One owner's route through the relay: what it was issued for, what a call on it may ask, and what
// became of each call.

import type { MercuryConnection, MercuryProtocol } from '../../shared/mercury-connections'
import type { MercuryProviderFault } from '../../shared/mercury-profiles'
import type { MercurySpendRefusal } from '../../shared/mercury-spend'
import { asRecord } from './mercury-provider-wire'
import type { UpstreamAuthorization } from './mercury-wire-dispatch'

/** Why a route refuses a call before anything reaches a provider. */
export type MercuryRouteRefusal = { status: 403 | 409 | 429 | 503; message: string }

/** What became of one attributed call: what was sent, where to, and what answered. */
export type MercuryRouteCall = {
  attemptId: string
  /** `cut` left the host but ended without a whole answer, so what was billed is unknown. */
  end: 'not-sent' | 'cut' | 'unreachable' | 'rejected' | 'answered'
  spendRefusal: MercurySpendRefusal | null
  destination: string | null
  /** As the request itself asked for them. */
  effort: string | null
  maxOutputTokens: number
  status: number | null
  fault: MercuryProviderFault | null
  /** As the provider names it in its answer; null when it names none. */
  servedModel: string | null
}

export type MercuryRouteGrant = {
  profileKey: string
  credentialRef: string
  /** Read per request, so a model change or a pause applies to the next call at once. */
  admit: () => { model: string } | MercuryRouteRefusal
  connection?: MercuryConnection
  authorizeUpstream?: () => Promise<UpstreamAuthorization>
  /** The most a request on this route may ask for; the relay's own limits when absent. */
  bounds?: { efforts: readonly string[]; maxOutputTokens: number }
  /** Called once for each attributed call, after its spend settled. */
  onCallEnded?: (call: Readonly<MercuryRouteCall>) => void
}

export type MercuryProviderRoute = {
  /** The launch this route serves; grants are minted for exactly one. */
  launchId: string
  /** Loopback base ending in `/v1/messages`, `/v1/chat/completions`, or `/v1/responses`. */
  baseUrl: string
  /** The owner's route token: random, scoped to this route, worthless upstream. */
  token: string
  revoke: () => void
}

export type MercuryRoute = {
  id: string
  token: Buffer
  revoked: boolean
  profileKey: string
  credentialRef: string
  admit: MercuryRouteGrant['admit']
  protocol: MercuryProtocol
  connection: MercuryConnection | undefined
  authorizeUpstream: MercuryRouteGrant['authorizeUpstream']
  bounds: MercuryRouteGrant['bounds']
  onCallEnded: MercuryRouteGrant['onCallEnded']
}

/** A call that has reserved nothing yet; null when it asks for more than its route allows. */
export function beginRouteCall(
  route: Pick<MercuryRoute, 'bounds' | 'onCallEnded'>,
  body: { text: string; maxTokens: number }
): MercuryRouteCall | null {
  const effort = route.bounds || route.onCallEnded ? readRequestedEffort(body.text) : null
  const { bounds } = route
  const isBeyond =
    bounds !== undefined &&
    (body.maxTokens > bounds.maxOutputTokens ||
      (effort !== null && !bounds.efforts.includes(effort)))
  return isBeyond
    ? null
    : {
        attemptId: '',
        end: 'not-sent',
        spendRefusal: null,
        destination: null,
        effort,
        maxOutputTokens: body.maxTokens,
        status: null,
        fault: null,
        servedModel: null
      }
}

function readRequestedEffort(text: string): string | null {
  const body = asRecord(JSON.parse(text))
  const effort = body?.reasoning_effort ?? asRecord(body?.output_config)?.effort
  return typeof effort === 'string' ? effort : null
}

/** Messages puts the model on its opening `message`; Chat Completions on every chunk. */
export function readServedModel(data: unknown): string | null {
  const body = asRecord(data)
  const model = body?.model ?? asRecord(body?.message)?.model
  return typeof model === 'string' ? model : null
}
