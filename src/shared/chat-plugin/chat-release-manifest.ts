export const CHAT_RELEASE_ENVELOPE_FORMAT = 'quirky.chat-release.v1'
export const CHAT_RELEASE_ENVELOPE_MAX_BYTES = 32 * 1024 * 1024

export type ChatReleaseManifest = {
  schema: 1
  id: 'quirky.chat'
  version: string
  contract: number
  entry: string
  styles: string[]
  files: Record<string, { sha256: string; bytes: number }>
  requires: Record<string, string[]>
  builtAt: string
  sourceCommit?: string
}

export type ChatReleaseEnvelope = {
  format: typeof CHAT_RELEASE_ENVELOPE_FORMAT
  manifest: ChatReleaseManifest
  signature: string
  files: Record<string, string>
}

/** Raised for any manifest or envelope that fails validation; the message names the first problem. */
export class ChatReleaseInvalid extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChatReleaseInvalid'
  }
}

const FILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const ISO_UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const MANIFEST_KEYS: ReadonlySet<string> = new Set([
  'schema',
  'id',
  'version',
  'contract',
  'entry',
  'styles',
  'files',
  'requires',
  'builtAt',
  'sourceCommit'
])
const ENVELOPE_KEYS: ReadonlySet<string> = new Set(['format', 'manifest', 'signature', 'files'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new ChatReleaseInvalid(`${label} must be an object`)
  }
  return value
}

// unknown keys are refused because parsing would drop them from the bytes a signature covers
function requireOnlyKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string
) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new ChatReleaseInvalid(`${label} has unknown key "${key}"`)
    }
  }
}

// these keys can reach or shadow a prototype when a record is later copied or merged
function requireSafeRecordKey(key: string, label: string) {
  if (FORBIDDEN_RECORD_KEYS.has(key)) {
    throw new ChatReleaseInvalid(`${label} uses the reserved key "${key}"`)
  }
}

function requireFileName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !FILE_NAME_PATTERN.test(value)) {
    throw new ChatReleaseInvalid(`${label} is not a valid file name`)
  }
  return value
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ChatReleaseInvalid(`${label} must be a non-empty string`)
  }
  return value
}

function parseFileRecords(value: unknown): ChatReleaseManifest['files'] {
  const raw = requireRecord(value, 'files')
  const entries = Object.entries(raw).map(([name, record]) => {
    requireSafeRecordKey(name, 'files')
    requireFileName(name, `files key "${name}"`)
    const file = requireRecord(record, `files["${name}"]`)
    requireOnlyKeys(file, new Set(['sha256', 'bytes']), `files["${name}"]`)
    if (typeof file.sha256 !== 'string' || !SHA256_HEX_PATTERN.test(file.sha256)) {
      throw new ChatReleaseInvalid(`files["${name}"].sha256 must be lowercase hex sha256`)
    }
    if (typeof file.bytes !== 'number' || !Number.isSafeInteger(file.bytes) || file.bytes < 0) {
      throw new ChatReleaseInvalid(`files["${name}"].bytes must be a non-negative integer`)
    }
    return [name, { sha256: file.sha256, bytes: file.bytes }] as const
  })
  return Object.fromEntries(entries)
}

function parseRequires(value: unknown): ChatReleaseManifest['requires'] {
  const raw = requireRecord(value, 'requires')
  const entries = Object.entries(raw).map(([moduleId, names]) => {
    requireSafeRecordKey(moduleId, 'requires')
    if (moduleId.length === 0 || !Array.isArray(names) || names.length === 0) {
      throw new ChatReleaseInvalid(`requires["${moduleId}"] must be a non-empty list of names`)
    }
    const list = names.map((name) => requireString(name, `requires["${moduleId}"] name`))
    return [moduleId, list] as const
  })
  return Object.fromEntries(entries)
}

// a date that rolls over (Feb 30, hour 24) formats back to different digits
function isRealUtcTimestamp(value: string): boolean {
  if (!ISO_UTC_TIMESTAMP_PATTERN.test(value)) {
    return false
  }
  const parsed = new Date(value)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19)
}

export function parseChatReleaseManifest(value: unknown): ChatReleaseManifest {
  const raw = requireRecord(value, 'manifest')
  requireOnlyKeys(raw, MANIFEST_KEYS, 'manifest')
  if (raw.schema !== 1) {
    throw new ChatReleaseInvalid('manifest.schema must be 1')
  }
  if (raw.id !== 'quirky.chat') {
    throw new ChatReleaseInvalid('manifest.id must be "quirky.chat"')
  }
  if (typeof raw.version !== 'string' || !SEMVER_PATTERN.test(raw.version)) {
    throw new ChatReleaseInvalid('manifest.version must be semver')
  }
  if (typeof raw.contract !== 'number' || !Number.isSafeInteger(raw.contract) || raw.contract < 1) {
    throw new ChatReleaseInvalid('manifest.contract must be a positive integer')
  }
  const entry = requireFileName(raw.entry, 'manifest.entry')
  if (!Array.isArray(raw.styles)) {
    throw new ChatReleaseInvalid('manifest.styles must be a list')
  }
  const styles = raw.styles.map((style) => requireFileName(style, 'manifest.styles entry'))
  const files = parseFileRecords(raw.files)
  for (const name of [entry, ...styles]) {
    if (!Object.hasOwn(files, name)) {
      throw new ChatReleaseInvalid(`manifest.files has no record for "${name}"`)
    }
  }
  const requires = parseRequires(raw.requires)
  if (typeof raw.builtAt !== 'string' || !isRealUtcTimestamp(raw.builtAt)) {
    throw new ChatReleaseInvalid('manifest.builtAt must be an ISO timestamp')
  }
  const manifest: ChatReleaseManifest = {
    schema: 1,
    id: 'quirky.chat',
    version: raw.version,
    contract: raw.contract,
    entry,
    styles,
    files,
    requires,
    builtAt: raw.builtAt
  }
  if (raw.sourceCommit !== undefined) {
    manifest.sourceCommit = requireString(raw.sourceCommit, 'manifest.sourceCommit')
  }
  return manifest
}

/** Exact UTF-8 size of the envelope's JSON form; base64 and file-name text is ASCII, so lengths are bytes. */
function serializedEnvelopeBytes(
  manifest: ChatReleaseManifest,
  signature: string,
  files: readonly (readonly [string, string])[]
): number {
  const skeleton = {
    format: CHAT_RELEASE_ENVELOPE_FORMAT,
    manifest,
    signature: '',
    files: Object.fromEntries(files.map(([name]) => [name, '']))
  }
  const contentBytes = files.reduce((sum, [, content]) => sum + content.length, signature.length)
  return new TextEncoder().encode(JSON.stringify(skeleton)).length + contentBytes
}

export function parseChatReleaseEnvelope(value: unknown): ChatReleaseEnvelope {
  const raw = requireRecord(value, 'envelope')
  requireOnlyKeys(raw, ENVELOPE_KEYS, 'envelope')
  if (raw.format !== CHAT_RELEASE_ENVELOPE_FORMAT) {
    throw new ChatReleaseInvalid(`envelope.format must be "${CHAT_RELEASE_ENVELOPE_FORMAT}"`)
  }
  if (typeof raw.signature !== 'string' || !BASE64_PATTERN.test(raw.signature) || !raw.signature) {
    throw new ChatReleaseInvalid('envelope.signature must be base64')
  }
  const rawFiles = requireRecord(raw.files, 'envelope.files')
  let contentSize = raw.signature.length
  const entries = Object.entries(rawFiles).map(([name, content]) => {
    requireSafeRecordKey(name, 'envelope.files')
    requireFileName(name, `envelope.files key "${name}"`)
    if (typeof content !== 'string') {
      throw new ChatReleaseInvalid(`envelope.files["${name}"] must be base64`)
    }
    contentSize += content.length
    if (contentSize > CHAT_RELEASE_ENVELOPE_MAX_BYTES) {
      throw new ChatReleaseInvalid('envelope exceeds the 32 MiB cap')
    }
    if (!BASE64_PATTERN.test(content)) {
      throw new ChatReleaseInvalid(`envelope.files["${name}"] must be base64`)
    }
    return [name, content] as const
  })
  const manifest = parseChatReleaseManifest(raw.manifest)
  if (serializedEnvelopeBytes(manifest, raw.signature, entries) > CHAT_RELEASE_ENVELOPE_MAX_BYTES) {
    throw new ChatReleaseInvalid('envelope exceeds the 32 MiB cap')
  }
  const files = Object.fromEntries(entries)
  const manifestNames = Object.keys(manifest.files)
  if (
    manifestNames.length !== entries.length ||
    manifestNames.some((name) => !Object.hasOwn(files, name))
  ) {
    throw new ChatReleaseInvalid('envelope.files must match the manifest file list')
  }
  return { format: CHAT_RELEASE_ENVELOPE_FORMAT, manifest, signature: raw.signature, files }
}

function sortedKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortedKeysDeep)
  }
  if (isRecord(value)) {
    // null prototype so a "__proto__" key stays an ordinary entry instead of being dropped
    const sorted: Record<string, unknown> = Object.create(null)
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        sorted[key] = sortedKeysDeep(value[key])
      }
    }
    return sorted
  }
  return value
}

/** The exact bytes the release signature covers: key-sorted compact UTF-8 JSON. */
export function canonicalChatReleaseManifestBytes(manifest: ChatReleaseManifest): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(sortedKeysDeep(manifest)))
}

/** Hashing is injected so this module stays free of node:crypto and loads in the renderer. */
export function chatReleaseIdFor(
  manifest: ChatReleaseManifest,
  sha256Hex: (bytes: Uint8Array) => string
): string {
  return sha256Hex(canonicalChatReleaseManifestBytes(manifest))
}
