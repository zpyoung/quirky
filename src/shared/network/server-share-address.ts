import { parseManualNetworkAddress } from './manual-address'

export type ParseServerShareAddressResult = { ok: true; value: string } | { ok: false }

/** Server sharing accepts host overrides and WebSocket endpoints, but not HTTP(S) URLs. */
export function parseServerShareAddress(input: string): ParseServerShareAddressResult {
  const parsed = /^https?:\/\//i.test(input.trimStart()) ? null : parseManualNetworkAddress(input)
  return parsed?.ok ? { ok: true, value: parsed.address } : { ok: false }
}
