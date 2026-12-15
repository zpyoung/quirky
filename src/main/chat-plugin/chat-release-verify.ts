import { createHash, verify, type KeyObject } from 'node:crypto'
import {
  CHAT_RELEASE_ENVELOPE_MAX_BYTES,
  ChatReleaseInvalid,
  canonicalChatReleaseManifestBytes,
  chatReleaseIdFor,
  parseChatReleaseEnvelope,
  type ChatReleaseManifest
} from '../../shared/chat-plugin/chat-release-manifest'

export type ChatReleaseVerifyFailure =
  | 'malformed'
  | 'untrusted-signature'
  | 'hash-mismatch'
  | 'incompatible-contract'
  | 'too-large'

export type VerifiedChatRelease = {
  manifest: ChatReleaseManifest
  releaseId: string
  files: Map<string, Buffer>
  /** Base64 signature the release was verified under, kept so the store can record it. */
  signature: string
}

export type ChatReleaseVerifyResult =
  | ({ ok: true } & VerifiedChatRelease)
  | { ok: false; reason: ChatReleaseVerifyFailure; detail: string }

const SUPPORTED_CONTRACT = 1
// the shared parser measures the whole serialized envelope, so its size failure is matched by message
const ENVELOPE_TOO_LARGE_MESSAGE = 'envelope exceeds the 32 MiB cap'
// these names hold the manifest and signature inside a stored release directory
const RESERVED_FILE_NAMES: ReadonlySet<string> = new Set(['manifest.json', 'signature'])

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function fail(reason: ChatReleaseVerifyFailure, detail: string): ChatReleaseVerifyResult {
  return { ok: false, reason, detail }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function declaredEnvelopeChars(envelope: unknown): number {
  if (!isRecord(envelope)) {
    return 0
  }
  let size = typeof envelope.signature === 'string' ? envelope.signature.length : 0
  if (isRecord(envelope.files)) {
    for (const content of Object.values(envelope.files)) {
      size += typeof content === 'string' ? content.length : 0
    }
  }
  return size
}

function signedByTrustedKey(
  message: Uint8Array,
  signature: Buffer,
  keys: readonly KeyObject[]
): boolean {
  return keys.some((key) => {
    try {
      return verify(null, message, key, signature)
    } catch {
      return false
    }
  })
}

/**
 * Checks size, shape, signer, contract and file hashes, in that order, before anything touches disk.
 * Never throws; an envelope with no trusted signer fails as `untrusted-signature`.
 */
export function verifyChatReleaseEnvelope(
  envelope: unknown,
  keys: readonly KeyObject[]
): ChatReleaseVerifyResult {
  if (declaredEnvelopeChars(envelope) > CHAT_RELEASE_ENVELOPE_MAX_BYTES) {
    return fail('too-large', 'Envelope exceeds the 32 MiB cap')
  }
  let parsed: ReturnType<typeof parseChatReleaseEnvelope>
  try {
    parsed = parseChatReleaseEnvelope(envelope)
  } catch (error) {
    if (error instanceof ChatReleaseInvalid && error.message === ENVELOPE_TOO_LARGE_MESSAGE) {
      return fail('too-large', 'Envelope exceeds the 32 MiB cap')
    }
    return fail('malformed', error instanceof Error ? error.message : 'Envelope is invalid')
  }
  const { manifest } = parsed
  const reserved = Object.keys(manifest.files).find((name) => RESERVED_FILE_NAMES.has(name))
  if (reserved) {
    return fail('malformed', `File name "${reserved}" is reserved`)
  }
  if (
    !signedByTrustedKey(
      canonicalChatReleaseManifestBytes(manifest),
      Buffer.from(parsed.signature, 'base64'),
      keys
    )
  ) {
    return fail('untrusted-signature', 'Manifest is not signed by a trusted key')
  }
  if (manifest.contract !== SUPPORTED_CONTRACT) {
    return fail('incompatible-contract', `Release targets view contract ${manifest.contract}`)
  }
  const files = new Map<string, Buffer>()
  for (const [name, record] of Object.entries(manifest.files)) {
    const content = Buffer.from(parsed.files[name] ?? '', 'base64')
    if (content.length !== record.bytes || sha256Hex(content) !== record.sha256) {
      return fail('hash-mismatch', `File "${name}" does not match its manifest hash`)
    }
    files.set(name, content)
  }
  return {
    ok: true,
    manifest,
    releaseId: chatReleaseIdFor(manifest, sha256Hex),
    files,
    signature: parsed.signature
  }
}
