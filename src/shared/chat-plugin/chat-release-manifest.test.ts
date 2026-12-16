import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CHAT_RELEASE_ENVELOPE_FORMAT,
  CHAT_RELEASE_ENVELOPE_MAX_BYTES,
  ChatReleaseInvalid,
  canonicalChatReleaseManifestBytes,
  chatReleaseIdFor,
  parseChatReleaseEnvelope,
  parseChatReleaseManifest,
  type ChatReleaseManifest
} from './chat-release-manifest'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    id: 'quirky.chat',
    version: '1.2.3',
    contract: 1,
    entry: 'chat.mjs',
    styles: ['chat.css'],
    files: {
      'chat.mjs': { sha256: HASH_A, bytes: 10 },
      'chat.css': { sha256: HASH_B, bytes: 4 }
    },
    requires: { react: ['*'], '@/store': ['useAppStore'] },
    builtAt: '2026-12-15T10:00:00.000Z',
    ...overrides
  }
}

function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: CHAT_RELEASE_ENVELOPE_FORMAT,
    manifest: manifest(),
    signature: Buffer.from('sig').toString('base64'),
    files: {
      'chat.mjs': Buffer.from('export {}').toString('base64'),
      'chat.css': Buffer.from('a{}').toString('base64')
    },
    ...overrides
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

describe('parseChatReleaseManifest', () => {
  it('accepts a complete manifest', () => {
    expect(parseChatReleaseManifest(manifest()).version).toBe('1.2.3')
  })

  it('keeps the optional source commit', () => {
    expect(parseChatReleaseManifest(manifest({ sourceCommit: 'abc123' })).sourceCommit).toBe(
      'abc123'
    )
  })

  it.each([
    ['a non-object', 'nope'],
    ['an unknown key that a signature would not cover after parsing', manifest({ extra: 1 })],
    ['another schema', manifest({ schema: 2 })],
    ['another id', manifest({ id: 'quirky.other' })],
    ['a non-semver version', manifest({ version: '1.2' })],
    ['a fractional contract', manifest({ contract: 1.5 })],
    ['an entry that is a path', manifest({ entry: 'dist/chat.mjs' })],
    ['an absolute entry', manifest({ entry: '/chat.mjs' })],
    ['a traversal style', manifest({ styles: ['../chat.css'] })],
    ['an entry with no file record', manifest({ entry: 'other.mjs' })],
    [
      'a short hash',
      manifest({
        files: {
          'chat.mjs': { sha256: 'abc', bytes: 1 },
          'chat.css': { sha256: HASH_B, bytes: 4 }
        }
      })
    ],
    [
      'an uppercase hash',
      manifest({
        files: {
          'chat.mjs': { sha256: 'A'.repeat(64), bytes: 1 },
          'chat.css': { sha256: HASH_B, bytes: 4 }
        }
      })
    ],
    [
      'a negative byte count',
      manifest({
        files: {
          'chat.mjs': { sha256: HASH_A, bytes: -1 },
          'chat.css': { sha256: HASH_B, bytes: 4 }
        }
      })
    ],
    ['an empty names list', manifest({ requires: { react: [] } })],
    ['a non-string name', manifest({ requires: { react: [1] } })],
    ['a bad timestamp', manifest({ builtAt: 'yesterday' })],
    ['a calendar date that does not exist', manifest({ builtAt: '2026-02-30T00:00:00.000Z' })],
    ['an hour that rolls into the next day', manifest({ builtAt: '2026-12-15T24:00:00.000Z' })],
    ['a timestamp with no UTC designator', manifest({ builtAt: '2026-12-15T10:00:00' })],
    ['a numeric prerelease with a leading zero', manifest({ version: '1.0.0-01' })],
    ['a numeric prerelease part with a leading zero', manifest({ version: '1.0.0-rc.01' })],
    ['a leading-zero core version', manifest({ version: '01.0.0' })],
    ['a __proto__ requires key', manifest({ requires: JSON.parse('{"__proto__":["x"]}') })],
    ['a constructor requires key', manifest({ requires: { constructor: ['x'] } })],
    ['a prototype requires key', manifest({ requires: { prototype: ['x'] } })],
    [
      'a constructor file record',
      manifest({
        entry: 'constructor',
        styles: [],
        files: { constructor: { sha256: HASH_A, bytes: 1 } }
      })
    ]
  ])('rejects %s', (_label, value) => {
    expect(() => parseChatReleaseManifest(value)).toThrow(ChatReleaseInvalid)
  })

  it.each(['1.0.0-0', '1.0.0-rc.1', '1.0.0-0a', '1.0.0-alpha-01', '1.0.0-rc.1+build.01'])(
    'accepts the semver version %s',
    (version) => {
      expect(parseChatReleaseManifest(manifest({ version })).version).toBe(version)
    }
  )

  it.each(['2026-12-15T10:00:00Z', '2026-12-15T10:00:00.5Z', '2024-02-29T23:59:59.999Z'])(
    'accepts the UTC timestamp %s',
    (builtAt) => {
      expect(parseChatReleaseManifest(manifest({ builtAt })).builtAt).toBe(builtAt)
    }
  )

  it('rejects a file name longer than 64 characters', () => {
    const long = `${'a'.repeat(64)}.mjs`
    expect(() =>
      parseChatReleaseManifest(
        manifest({ entry: long, files: { [long]: { sha256: HASH_A, bytes: 1 } }, styles: [] })
      )
    ).toThrow(ChatReleaseInvalid)
  })
})

describe('canonicalChatReleaseManifestBytes', () => {
  it('sorts keys at every depth, keeps array order and drops whitespace', () => {
    const parsed = parseChatReleaseManifest(manifest())
    const text = new TextDecoder().decode(canonicalChatReleaseManifestBytes(parsed))
    expect(text).toBe(
      '{"builtAt":"2026-12-15T10:00:00.000Z","contract":1,"entry":"chat.mjs",' +
        `"files":{"chat.css":{"bytes":4,"sha256":"${HASH_B}"},"chat.mjs":{"bytes":10,"sha256":"${HASH_A}"}},` +
        '"id":"quirky.chat","requires":{"@/store":["useAppStore"],"react":["*"]},' +
        '"schema":1,"styles":["chat.css"],"version":"1.2.3"}'
    )
  })

  it('is identical for manifests that differ only in key order', () => {
    const reordered = Object.fromEntries(Object.entries(manifest()).toReversed())
    expect(canonicalChatReleaseManifestBytes(parseChatReleaseManifest(reordered))).toEqual(
      canonicalChatReleaseManifestBytes(parseChatReleaseManifest(manifest()))
    )
  })

  it('keeps every requires key so the signature covers them all', () => {
    const parsed = parseChatReleaseManifest(manifest({ requires: { react: ['*'] } }))
    const text = new TextDecoder().decode(canonicalChatReleaseManifestBytes(parsed))
    expect(text).toContain('"requires":{"react":["*"]}')
  })

  it('does not drop a __proto__ key that a hand-built manifest carries', () => {
    const parsed: ChatReleaseManifest = {
      ...parseChatReleaseManifest(manifest()),
      requires: JSON.parse('{"__proto__":["someExport"]}')
    }
    const text = new TextDecoder().decode(canonicalChatReleaseManifestBytes(parsed))
    expect(text).toContain('"requires":{"__proto__":["someExport"]}')
  })

  it('omits an absent source commit', () => {
    const text = new TextDecoder().decode(
      canonicalChatReleaseManifestBytes(parseChatReleaseManifest(manifest()))
    )
    expect(text).not.toContain('sourceCommit')
  })
})

describe('chatReleaseIdFor', () => {
  it('is the hex sha256 of the canonical bytes', () => {
    const parsed: ChatReleaseManifest = parseChatReleaseManifest(manifest())
    expect(chatReleaseIdFor(parsed, sha256Hex)).toBe(
      sha256Hex(canonicalChatReleaseManifestBytes(parsed))
    )
  })

  it('changes when any covered field changes', () => {
    const a = parseChatReleaseManifest(manifest())
    const b = parseChatReleaseManifest(manifest({ version: '1.2.4' }))
    expect(chatReleaseIdFor(a, sha256Hex)).not.toBe(chatReleaseIdFor(b, sha256Hex))
  })
})

describe('parseChatReleaseEnvelope', () => {
  it('accepts a well-formed envelope', () => {
    const parsed = parseChatReleaseEnvelope(envelope())
    expect(parsed.format).toBe(CHAT_RELEASE_ENVELOPE_FORMAT)
    expect(Object.keys(parsed.files).sort()).toEqual(['chat.css', 'chat.mjs'])
  })

  it.each([
    ['a wrong format', envelope({ format: 'quirky.chat-release.v2' })],
    ['a missing signature', envelope({ signature: 7 })],
    ['a signature that is not base64', envelope({ signature: 'not base64!' })],
    ['an unknown key', envelope({ extra: true })],
    ['an invalid manifest', envelope({ manifest: manifest({ schema: 2 }) })],
    ['a file that is not base64', envelope({ files: { 'chat.mjs': '***', 'chat.css': 'YQ==' } })],
    ['a missing manifest file', envelope({ files: { 'chat.mjs': 'YQ==' } })],
    [
      'a file the manifest does not list',
      envelope({ files: { 'chat.mjs': 'YQ==', 'chat.css': 'YQ==', 'extra.mjs': 'YQ==' } })
    ],
    ['a path-like file name', envelope({ files: { '../chat.mjs': 'YQ==', 'chat.css': 'YQ==' } })],
    [
      'a constructor file',
      envelope({
        manifest: manifest({
          entry: 'constructor',
          styles: [],
          files: { constructor: { sha256: HASH_A, bytes: 1 } }
        }),
        files: { constructor: 'YQ==' }
      })
    ]
  ])('rejects %s', (_label, value) => {
    expect(() => parseChatReleaseEnvelope(value)).toThrow(ChatReleaseInvalid)
  })

  it('rejects an envelope over the size cap', () => {
    const oversized = 'A'.repeat(CHAT_RELEASE_ENVELOPE_MAX_BYTES + 4)
    expect(() =>
      parseChatReleaseEnvelope(envelope({ files: { 'chat.mjs': oversized, 'chat.css': 'YQ==' } }))
    ).toThrow(ChatReleaseInvalid)
  })

  it('counts the manifest against the size cap', () => {
    const bloated = manifest({ sourceCommit: 'x'.repeat(CHAT_RELEASE_ENVELOPE_MAX_BYTES) })
    expect(() => parseChatReleaseEnvelope(envelope({ manifest: bloated }))).toThrow(/32 MiB cap/)
  })

  it('counts oversized requires lists against the size cap', () => {
    const bloated = manifest({
      requires: { host: ['a'.repeat(CHAT_RELEASE_ENVELOPE_MAX_BYTES)] }
    })
    expect(() => parseChatReleaseEnvelope(envelope({ manifest: bloated }))).toThrow(/32 MiB cap/)
  })

  it('accepts an envelope whose serialized form is exactly at the cap', () => {
    const base = manifest({ sourceCommit: 'x' })
    const baseBytes = JSON.stringify(envelope({ manifest: base })).length
    const padded = manifest({
      sourceCommit: 'x'.repeat(CHAT_RELEASE_ENVELOPE_MAX_BYTES - baseBytes + 1)
    })
    const exact = envelope({ manifest: padded })
    expect(JSON.stringify(exact).length).toBe(CHAT_RELEASE_ENVELOPE_MAX_BYTES)
    expect(() => parseChatReleaseEnvelope(exact)).not.toThrow()
    const over = envelope({
      manifest: manifest({
        sourceCommit: 'x'.repeat(CHAT_RELEASE_ENVELOPE_MAX_BYTES - baseBytes + 2)
      })
    })
    expect(() => parseChatReleaseEnvelope(over)).toThrow(/32 MiB cap/)
  })
})
