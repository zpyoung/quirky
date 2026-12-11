import { describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import { deriveSharedKey } from '../../../shared/e2ee-crypto'
import { deriveMobileE2EEV2KeySchedule } from '../../../shared/mobile-e2ee-v2-node-key-schedule'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake,
  type MobileE2EEV2Hello
} from '../../../shared/mobile-e2ee-v2-contract'
import { sealMobileE2EEV2Frame } from '../../../shared/mobile-e2ee-v2-framing'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/paired-e2ee-node-primitives'
import { PairedE2EEV2ClientSession } from '../../../shared/paired-e2ee-v2-client-session'
import {
  DesktopMobileE2EEV2Session,
  MAX_MOBILE_E2EE_V2_TEXT_FRAME_BASE64_CHARACTERS
} from './mobile-e2ee-v2-desktop-session'

const server = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(1))
const client = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(2))

function hello(): MobileE2EEV2Hello {
  return {
    type: 'e2ee_hello',
    v: 2,
    clientPublicKeyB64: Buffer.from(client.publicKey).toString('base64'),
    clientNonceB64: Buffer.from(new Uint8Array(32).fill(3)).toString('base64'),
    capabilities: { framing: [2], payloadKinds: ['text', 'binary'] },
    context: {
      protocol: 'quirky-mobile-e2ee',
      initiator: 'mobile',
      responder: 'desktop',
      transport: 'relay',
      relayHostId: 'AbCdEf0123_-xyZ9'
    }
  }
}

describe('desktop mobile E2EE v2 session', () => {
  it('rejects oversized text frames before base64 decoding', () => {
    const session = DesktopMobileE2EEV2Session.create({
      hello: hello(),
      serverSecretKey: server.secretKey,
      expectedContext: { transport: 'relay', relayHostId: 'AbCdEf0123_-xyZ9' },
      randomBytes: () => new Uint8Array(32).fill(4)
    })!
    const decode = vi.spyOn(Buffer, 'from')

    expect(
      session.openText('A'.repeat(MAX_MOBILE_E2EE_V2_TEXT_FRAME_BASE64_CHARACTERS + 1))
    ).toBeNull()
    expect(decode).not.toHaveBeenCalled()
    decode.mockRestore()
  })

  it('creates a fresh ready message and opens exact-next auth counter zero', () => {
    const clientHello = hello()
    const session = DesktopMobileE2EEV2Session.create({
      hello: clientHello,
      serverSecretKey: server.secretKey,
      expectedContext: { transport: 'relay', relayHostId: 'AbCdEf0123_-xyZ9' },
      randomBytes: () => new Uint8Array(32).fill(4)
    })!
    const handshake = validateMobileE2EEV2Handshake(clientHello, session.ready)!
    const schedule = deriveMobileE2EEV2KeySchedule({
      sharedSecret: deriveSharedKey(client.secretKey, server.publicKey),
      transcript: encodeMobileE2EEV2Transcript(handshake),
      clientNonce: handshake.clientNonce,
      desktopNonce: handshake.desktopNonce
    })
    const auth = JSON.stringify({
      type: 'e2ee_auth',
      v: 2,
      transcriptHashB64: session.transcriptHashB64,
      deviceToken: 'token'
    })
    const frame = sealMobileE2EEV2Frame({
      payload: new TextEncoder().encode(auth),
      key: schedule.mobileToDesktopKey,
      sessionId: schedule.sessionId,
      direction: 'mobile-to-desktop',
      payloadKind: 'text',
      counter: 0n
    })

    expect(session.openText(Buffer.from(frame).toString('base64'))).toBe(auth)
    expect(session.openText(Buffer.from(frame).toString('base64'))).toBeNull()
  })

  it('binds the negotiated cipher and authenticates exact-next AES text and binary frames', () => {
    const offered = PairedE2EEV2ClientSession.create({
      primitives: NODE_PAIRED_E2EE_PRIMITIVES,
      desktopPublicKeyB64: Buffer.from(server.publicKey).toString('base64'),
      clientKeyPair: client,
      clientNonce: new Uint8Array(32).fill(3),
      transport: 'direct',
      ciphers: ['aes-256-gcm', 'xsalsa20-poly1305']
    })
    const host = DesktopMobileE2EEV2Session.create({
      hello: offered.hello,
      serverSecretKey: server.secretKey,
      expectedContext: { transport: 'direct' },
      randomBytes: () => new Uint8Array(32).fill(4)
    })
    if (!host) {
      throw new Error('Client and host both support AES-256-GCM')
    }
    expect(host.ready.selection.cipher).toBe('aes-256-gcm')
    const withoutSelection = { framing: 2, payloadKinds: ['text', 'binary'] }
    expect(offered.acceptReady({ ...host.ready, selection: withoutSelection })).toBe(false)
    expect(offered.acceptReady(host.ready)).toBe(true)
    expect(offered.transcriptHashB64).toBe(host.transcriptHashB64)

    const auth = offered.sealText('sealed-v2')
    expect(host.openText(auth)).toBe('sealed-v2')
    const payload = new Uint8Array([3, 1, 4])
    const nextFrame = offered.sealBinary(payload)
    const alteredTag = nextFrame.slice()
    alteredTag[12] = (alteredTag[12] ?? 0) ^ 1
    expect(host.openBinary(alteredTag)).toBeNull()
    expect(Array.from(host.openBinary(nextFrame) ?? [])).toEqual([3, 1, 4])
    expect(host.openBinary(nextFrame)).toBeNull()
    expect(Array.from(offered.openBinary(host.sealBinary(payload)) ?? [])).toEqual([3, 1, 4])
  })

  it('rejects a transport or relayHostId mismatch before deriving keys', () => {
    expect(
      DesktopMobileE2EEV2Session.create({
        hello: hello(),
        serverSecretKey: server.secretKey,
        expectedContext: { transport: 'direct' }
      })
    ).toBeNull()
  })

  it('shares one outbound counter across text and binary', () => {
    const session = DesktopMobileE2EEV2Session.create({
      hello: hello(),
      serverSecretKey: server.secretKey,
      expectedContext: { transport: 'relay', relayHostId: 'AbCdEf0123_-xyZ9' },
      randomBytes: () => new Uint8Array(32).fill(4)
    })!

    const text = Buffer.from(session.sealText('one'), 'base64')
    const binary = session.sealBinary(new Uint8Array([2]))
    expect(text.subarray(16, 24)).toEqual(Buffer.alloc(8, 0))
    expect(binary.subarray(16, 24)).toEqual(Uint8Array.from(Buffer.from('0000000000000001', 'hex')))
  })
})
