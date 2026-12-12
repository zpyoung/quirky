import { PAIRING_ENDPOINT_MAX_CHARACTERS } from '../mobile-pairing-protocol-limits'
import { isPairingWildcardHostname, normalizePairingUrl } from './pairing-url'

const HOSTNAME_MAX_LENGTH = 253
const MAX_PORT = 65535

export type ParseManualAddressResult = { ok: true; address: string } | { ok: false; error: string }

/** Validate a pairing endpoint without replacing the user's spelling with a normalized URL. */
export function parseManualNetworkAddress(input: string): ParseManualAddressResult {
  const address = input.trim()
  if (address && address.length <= PAIRING_ENDPOINT_MAX_CHARACTERS && !/\s/.test(address)) {
    const valid = address.includes('://')
      ? normalizePairingUrl(address) !== null
      : validHost(address) || validIpv6(address)
    if (valid) {
      return { ok: true, address }
    }
  }
  return { ok: false, error: 'Enter an IPv4/IPv6 address, hostname, or HTTP(S)/WebSocket URL' }
}

function validPort(port: string): boolean {
  // leading zeros could pad an otherwise valid port beyond the hostname length limit.
  return /^[1-9]\d{0,4}$/.test(port) && Number(port) <= MAX_PORT
}

function validHost(address: string): boolean {
  const [host, port, extra] = address.split(':', 3)
  if (
    extra !== undefined ||
    host.length > HOSTNAME_MAX_LENGTH ||
    (port !== undefined && !validPort(port))
  ) {
    return false
  }

  const labels = host.split('.')
  // WHATWG URLs interpret a numeric or hex final label as IPv4, so accept only canonical
  // dotted quads here or the main process could dial a different host.
  if (/(?:^|\.)(?:\d+|0x[\da-f]*)$/i.test(host)) {
    return (
      labels.length === 4 &&
      host !== '0.0.0.0' &&
      labels.every((label) => /^(?:0|[1-9]\d{0,2})$/.test(label) && Number(label) <= 255)
    )
  }
  // RFC 1123 labels cover LAN, DDNS and MagicDNS names alike.
  return labels.every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))
}

function validIpv6(address: string): boolean {
  const literal = /^\[([^\]]+)\](?::(\d+))?$/.exec(address)
  const port = literal?.[2]
  if ((!literal && !address.includes(':')) || (port !== undefined && !validPort(port))) {
    return false
  }
  try {
    const { hostname } = new URL(`ws://[${literal?.[1] ?? address}]`)
    return hostname.includes(':') && !isPairingWildcardHostname(hostname)
  } catch {
    return false
  }
}
