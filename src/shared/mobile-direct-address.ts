import { isTailnetIPv4Address } from './tailnet-address'

export const MOBILE_DIRECT_ADDRESS_CAPABILITY = 'mobile.directAddress.v1'

type DirectAddressClass = 'lan' | 'tailnet'

function addressClass(address: string): DirectAddressClass | null {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(address)) {
    return null
  }
  const [first, second, third, fourth] = address.split('.').map(Number)
  if (Math.max(first, second, third, fourth) > 255) {
    return null
  }
  if (isTailnetIPv4Address(address)) {
    return 'tailnet'
  }
  return first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
    ? 'lan'
    : null
}

function directEndpoint(
  endpoint: string
): { port: string; addressClass: DirectAddressClass } | null {
  const match = /^ws:\/\/([\d.]+):([1-9]\d{0,4})\/?$/.exec(endpoint)
  if (!match || Number(match[2]) > 65535) {
    return null
  }
  const scope = addressClass(match[1])
  return scope ? { port: match[2], addressClass: scope } : null
}

export function canFollowMobileDirectAddress(endpoint: string): boolean {
  return directEndpoint(endpoint) !== null
}

export function compatibleMobileDirectEndpoint(original: string, candidate: string): boolean {
  const source = directEndpoint(original)
  const next = directEndpoint(candidate)
  return source !== null && next?.addressClass === source.addressClass && next.port === source.port
}
