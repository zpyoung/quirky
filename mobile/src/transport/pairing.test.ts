import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodePairingUrl, extractPairingCodeFromUrl, parsePairingCode } from './pairing'
import type { PairingOffer } from './types'

const offer: PairingOffer = {
  v: 2,
  endpoint: 'ws://100.102.47.57:6768',
  deviceToken: 'token-abc',
  publicKeyB64: 'pubkey-xyz'
}

function encodeOffer(input: PairingOffer = offer): string {
  return btoa(JSON.stringify(input)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pairing deep links', () => {
  it.each([
    ['extracts the QR pairing code from the hash payload', 'quirky://pair#abc123', 'abc123'],
    ['extracts the pairing code from a query param', 'quirky://pair?code=abc123', 'abc123'],
    ['accepts scanner casing and whitespace', '  QUIRKY://PAIR?code=abc123\n', 'abc123'],
    ['rejects a lookalike route', 'quirky://pairing?code=abc123', null],
    ['rejects a suffixed route', 'quirky://pair-extra?code=abc123', null],
    [
      'prefers the query code over the hash',
      'quirky://pair?code=query-code#hash-code',
      'query-code'
    ],
    ['ignores an empty URL', 'quirky://pair', null],
    ['ignores an unrelated URL', 'https://example.com/pair#abc123', null]
  ])('%s', (_name, url, code) => {
    expect(extractPairingCodeFromUrl(url)).toBe(code)
  })

  it('decodes desktop QR payloads when atob requires base64 padding', () => {
    const realAtob = globalThis.atob
    vi.stubGlobal('atob', (input: string) => {
      if (input.length % 4 !== 0) {
        throw new Error('Invalid base64 length')
      }
      return realAtob(input)
    })

    expect(decodePairingUrl(`quirky://pair?code=${encodeOffer()}`)).toEqual(offer)
  })

  it('parses a full pairing URL and a bare copied code', () => {
    const code = encodeOffer()

    expect(parsePairingCode(`quirky://pair?code=${code}`)).toEqual(offer)
    expect(parsePairingCode(code)).toEqual(offer)
  })

  it('preserves a TLS reverse-proxy endpoint with an explicit port and path', () => {
    const proxiedOffer = {
      ...offer,
      endpoint: 'wss://proxy.example:443/quirky/runtime'
    }
    const code = encodeOffer(proxiedOffer)

    expect(parsePairingCode(code)).toEqual(proxiedOffer)
  })
})
