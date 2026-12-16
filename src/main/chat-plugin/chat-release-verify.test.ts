import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CHAT_RELEASE_ENVELOPE_FORMAT,
  canonicalChatReleaseManifestBytes,
  type ChatReleaseManifest
} from '../../shared/chat-plugin/chat-release-manifest'
import { chatReleaseTrustedKeys } from './chat-release-trust'
import { verifyChatReleaseEnvelope } from './chat-release-verify'

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function newKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { publicKey, privateKey }
}

const ENTRY = Buffer.from('export const contract = 1')
const STYLE = Buffer.from('.chat{}')

function manifestFor(overrides: Partial<ChatReleaseManifest> = {}): ChatReleaseManifest {
  return {
    schema: 1,
    id: 'quirky.chat',
    version: '1.2.3',
    contract: 1,
    entry: 'chat.mjs',
    styles: ['chat.css'],
    files: {
      'chat.mjs': { sha256: sha256Hex(ENTRY), bytes: ENTRY.length },
      'chat.css': { sha256: sha256Hex(STYLE), bytes: STYLE.length }
    },
    requires: { react: ['*'] },
    builtAt: '2026-12-15T10:00:00.000Z',
    ...overrides
  }
}

function envelopeFor(
  manifest: ChatReleaseManifest,
  privateKey: KeyObject,
  files: Record<string, string> = {
    'chat.mjs': ENTRY.toString('base64'),
    'chat.css': STYLE.toString('base64')
  }
) {
  const signature = sign(null, canonicalChatReleaseManifestBytes(manifest), privateKey)
  return {
    format: CHAT_RELEASE_ENVELOPE_FORMAT,
    manifest,
    signature: signature.toString('base64'),
    files
  }
}

describe('verifyChatReleaseEnvelope', () => {
  it('accepts a signed envelope and returns decoded files and the release id', () => {
    const { publicKey, privateKey } = newKeys()
    const result = verifyChatReleaseEnvelope(envelopeFor(manifestFor(), privateKey), [publicKey])
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.releaseId).toBe(sha256Hex(canonicalChatReleaseManifestBytes(result.manifest)))
    expect(result.files.get('chat.mjs')?.equals(ENTRY)).toBe(true)
    expect(result.files.get('chat.css')?.equals(STYLE)).toBe(true)
  })

  it('rejects every envelope when no key is trusted, as production does with an empty list', () => {
    const { privateKey } = newKeys()
    const result = verifyChatReleaseEnvelope(envelopeFor(manifestFor(), privateKey), [])
    expect(result).toMatchObject({ ok: false, reason: 'untrusted-signature' })
  })

  it('rejects a signature made by a different key', () => {
    const signer = newKeys()
    const other = newKeys()
    const result = verifyChatReleaseEnvelope(envelopeFor(manifestFor(), signer.privateKey), [
      other.publicKey
    ])
    expect(result).toMatchObject({ ok: false, reason: 'untrusted-signature' })
  })

  it('accepts a signature from any one of several trusted keys', () => {
    const signer = newKeys()
    const other = newKeys()
    const result = verifyChatReleaseEnvelope(envelopeFor(manifestFor(), signer.privateKey), [
      other.publicKey,
      signer.publicKey
    ])
    expect(result.ok).toBe(true)
  })

  it('rejects a manifest edited after signing', () => {
    const { publicKey, privateKey } = newKeys()
    const signed = envelopeFor(manifestFor(), privateKey)
    const tampered = { ...signed, manifest: manifestFor({ version: '9.9.9' }) }
    expect(verifyChatReleaseEnvelope(tampered, [publicKey])).toMatchObject({
      ok: false,
      reason: 'untrusted-signature'
    })
  })

  it('rejects file content that does not match the signed hash', () => {
    const { publicKey, privateKey } = newKeys()
    const envelope = envelopeFor(manifestFor(), privateKey, {
      'chat.mjs': Buffer.from('export const contract = 2').toString('base64'),
      'chat.css': STYLE.toString('base64')
    })
    expect(verifyChatReleaseEnvelope(envelope, [publicKey])).toMatchObject({
      ok: false,
      reason: 'hash-mismatch'
    })
  })

  it('rejects a release for another view contract only after the signature checks out', () => {
    const { publicKey, privateKey } = newKeys()
    const envelope = envelopeFor(manifestFor({ contract: 2 }), privateKey)
    expect(verifyChatReleaseEnvelope(envelope, [publicKey])).toMatchObject({
      ok: false,
      reason: 'incompatible-contract'
    })
    expect(verifyChatReleaseEnvelope(envelope, [])).toMatchObject({
      ok: false,
      reason: 'untrusted-signature'
    })
  })

  it('reports malformed input without throwing', () => {
    const { publicKey } = newKeys()
    for (const value of [null, 'text', 42, {}, { format: 'other' }]) {
      expect(verifyChatReleaseEnvelope(value, [publicKey])).toMatchObject({
        ok: false,
        reason: 'malformed'
      })
    }
  })

  it('rejects an envelope over the size cap before parsing it', () => {
    const { publicKey, privateKey } = newKeys()
    const huge = 'A'.repeat(32 * 1024 * 1024 + 4)
    const envelope = envelopeFor(manifestFor(), privateKey, { 'chat.mjs': huge })
    expect(verifyChatReleaseEnvelope(envelope, [publicKey])).toMatchObject({
      ok: false,
      reason: 'too-large'
    })
  })

  it('reports an envelope pushed over the cap by its manifest as too-large', () => {
    const { publicKey, privateKey } = newKeys()
    const manifest = manifestFor({ sourceCommit: 'x'.repeat(32 * 1024 * 1024) })
    expect(verifyChatReleaseEnvelope(envelopeFor(manifest, privateKey), [publicKey])).toMatchObject(
      {
        ok: false,
        reason: 'too-large'
      }
    )
  })

  it('refuses file names the store keeps for its own records', () => {
    const { publicKey, privateKey } = newKeys()
    const manifest = manifestFor({
      files: {
        'chat.mjs': { sha256: sha256Hex(ENTRY), bytes: ENTRY.length },
        'chat.css': { sha256: sha256Hex(STYLE), bytes: STYLE.length },
        signature: { sha256: sha256Hex(STYLE), bytes: STYLE.length }
      }
    })
    const envelope = envelopeFor(manifest, privateKey, {
      'chat.mjs': ENTRY.toString('base64'),
      'chat.css': STYLE.toString('base64'),
      signature: STYLE.toString('base64')
    })
    expect(verifyChatReleaseEnvelope(envelope, [publicKey])).toMatchObject({
      ok: false,
      reason: 'malformed'
    })
  })
})

describe('chatReleaseTrustedKeys', () => {
  const { publicKey } = newKeys()
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const env = { QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: pem }

  it('adds the test key only when the app is not packaged', () => {
    expect(chatReleaseTrustedKeys(env, false)).toHaveLength(1)
    expect(chatReleaseTrustedKeys(env, true)).toHaveLength(0)
  })

  it('trusts nothing by default', () => {
    expect(chatReleaseTrustedKeys({}, false)).toHaveLength(0)
    expect(chatReleaseTrustedKeys({}, true)).toHaveLength(0)
  })

  it('ignores a test key that is not an Ed25519 SPKI public key', () => {
    expect(
      chatReleaseTrustedKeys({ QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: 'not a key' }, false)
    ).toHaveLength(0)
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey
    const rsaPem = rsa.export({ type: 'spki', format: 'pem' }).toString()
    expect(
      chatReleaseTrustedKeys({ QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: rsaPem }, false)
    ).toHaveLength(0)
  })

  it('verifies a release signed by the unpackaged test key', () => {
    const pair = newKeys()
    const testPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const keys = chatReleaseTrustedKeys({ QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY: testPem }, false)
    expect(verifyChatReleaseEnvelope(envelopeFor(manifestFor(), pair.privateKey), keys).ok).toBe(
      true
    )
  })
})
