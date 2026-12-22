import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'

import { resolvePairConfirmRouteState } from './pair-confirm-state'
import type { PairingOffer } from './types'

function encodeOffer(offer: PairingOffer): string {
  return Buffer.from(JSON.stringify(offer))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

describe('resolvePairConfirmRouteState', () => {
  const offer: PairingOffer = {
    v: 2,
    endpoint: 'ws://192.168.1.10:6768',
    deviceToken: 'token-abc',
    publicKeyB64: 'pubkey-xyz'
  }

  it.each([
    ['a valid pairing code', encodeOffer(offer)],
    ['a full pairing URL', `quirky://pair#${encodeOffer(offer)}`]
  ])('accepts %s', (_name, input) => {
    expect(resolvePairConfirmRouteState(input)).toEqual({
      kind: 'ready',
      offer,
      errorMessage: ''
    })
  })

  it.each([
    ['a missing', undefined, 'Missing pairing code'],
    ['an invalid', 'not a pairing code', 'Not a valid pairing code']
  ])('reports %s pairing code', (_name, input, errorMessage) => {
    expect(resolvePairConfirmRouteState(input)).toEqual({
      kind: 'error',
      offer: null,
      errorMessage
    })
  })
})
