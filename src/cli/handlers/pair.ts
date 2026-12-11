import type { CommandHandler } from '../dispatch'
import { getOptionalStringFlag, getPresentStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import {
  PAIRING_CREATE_OFFER_METHOD,
  PAIRING_OFFER_MAX_TTL_SECONDS,
  PAIRING_OFFER_MIN_TTL_SECONDS,
  type PairingCreateOfferParams,
  type PairingCreateOfferResult
} from '../../shared/pairing-create-offer-contract'

const TTL_UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 }

/** `--ttl 45m`, `2h`, `7d`, or plain seconds. */
export function parsePairingTtlSeconds(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  const match = /^(\d+)([smhd]?)$/u.exec(raw.trim())
  const seconds = match ? Number(match[1]) * TTL_UNIT_SECONDS[match[2] || 's']! : Number.NaN
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < PAIRING_OFFER_MIN_TTL_SECONDS ||
    seconds > PAIRING_OFFER_MAX_TTL_SECONDS
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--ttl expects a duration from 1m to 30d, such as 45m, 2h or 7d'
    )
  }
  return seconds
}

export function formatPairingOffer(offer: PairingCreateOfferResult): string {
  if (!offer.available) {
    return `Pairing is unavailable (${offer.reason}). ${offer.guidance}`
  }
  const lines: string[] = []
  if (offer.scope === 'mobile') {
    if (offer.qr) {
      lines.push(offer.qr.trimEnd(), '')
    }
    lines.push('Scan with Quirky Mobile (Pair), or paste this link:', offer.pairingUrl)
  } else {
    lines.push(
      'Paste this link in Quirky: Settings → Remote Quirky Servers → Add Server.',
      offer.pairingUrl
    )
    if (offer.webClientUrl) {
      lines.push('', 'Or open it in a browser:', offer.webClientUrl)
    }
  }
  if (offer.endpoint) {
    lines.push('', `The client will connect to ${offer.endpoint}.`)
  }
  lines.push(
    'Treat the link like a password: it grants access to this Quirky. It expires if unused.'
  )
  return lines.join('\n')
}

export const PAIR_HANDLERS: Record<string, CommandHandler> = {
  pair: async ({ client, flags, json }) => {
    const mobile = flags.get('mobile') === true
    if (flags.get('grant-desktop-control') === true && mobile) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--grant-desktop-control applies only to an access link, not --mobile'
      )
    }
    const params: PairingCreateOfferParams = {
      scope: mobile ? 'mobile' : 'runtime',
      address: getOptionalStringFlag(flags, 'address'),
      grantDesktopControl: flags.get('grant-desktop-control') === true,
      rotate: flags.get('rotate') === true,
      preserveListener: true
    }
    const ttlSeconds = parsePairingTtlSeconds(getPresentStringFlag(flags, 'ttl'))
    if (ttlSeconds !== undefined) {
      params.ttlSeconds = ttlSeconds
    }
    const response = await client
      .call<PairingCreateOfferResult>(PAIRING_CREATE_OFFER_METHOD, params)
      .catch((error: unknown) => {
        if (
          error instanceof RuntimeClientError &&
          (error.code === 'method_not_found' ||
            (error.code === 'invalid_argument' && error.message.includes('preserveListener')))
        ) {
          throw new RuntimeClientError(
            'capability_unsupported',
            'This Quirky host cannot guarantee pairing without changing the listener. Update the host or generate the offer in desktop Settings.'
          )
        }
        throw error
      })
    printResult(response, json, formatPairingOffer)
    if (!response.result.available) {
      process.exitCode = 1
    }
  }
}
