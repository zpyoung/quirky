import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() } }))

import {
  chatReleaseIdFor,
  type ChatReleaseManifest
} from '../../shared/chat-plugin/chat-release-manifest'
import {
  CHAT_RELEASE_CUSTOM_SCHEME,
  chatReleaseUrl,
  handleChatReleaseRequest,
  readStoredReleaseFile,
  type ChatReleaseFileReader
} from './chat-release-protocol'
import { installVerifiedRelease } from './chat-release-store'
import type { VerifiedChatRelease } from './chat-release-verify'

const RELEASE_ID = 'a'.repeat(64)

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function request(url: string, method = 'GET'): Request {
  return new Request(url, { method })
}

function readerFor(files: Record<string, string>): ChatReleaseFileReader {
  return async (releaseId, fileName) =>
    releaseId === RELEASE_ID && fileName in files ? Buffer.from(files[fileName]) : null
}

describe('chat release scheme', () => {
  it('is privileged for module imports from the file:// window', () => {
    expect(CHAT_RELEASE_CUSTOM_SCHEME.privileges).toEqual({
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    })
  })

  it('builds the entry url the status exposes', () => {
    expect(chatReleaseUrl(RELEASE_ID, 'chat.mjs')).toBe(
      `quirky-chat-release://release/${RELEASE_ID}/chat.mjs`
    )
  })
})

describe('handleChatReleaseRequest', () => {
  const read = readerFor({ 'chat.mjs': 'export {}', 'chat.css': '.a{}', 'notes.txt': 'x' })

  it('serves a module with the javascript type and a wildcard CORS origin', async () => {
    const response = await handleChatReleaseRequest(
      request(chatReleaseUrl(RELEASE_ID, 'chat.mjs')),
      read
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/javascript')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(await response.text()).toBe('export {}')
  })

  it('serves a stylesheet with the css type', async () => {
    const response = await handleChatReleaseRequest(
      request(chatReleaseUrl(RELEASE_ID, 'chat.css')),
      read
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/css')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  it('answers HEAD without a body', async () => {
    const response = await handleChatReleaseRequest(
      request(chatReleaseUrl(RELEASE_ID, 'chat.mjs'), 'HEAD'),
      read
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Length')).toBe('9')
    expect(await response.text()).toBe('')
  })

  it('refuses a listed file whose type is neither javascript nor css', async () => {
    const response = await handleChatReleaseRequest(
      request(chatReleaseUrl(RELEASE_ID, 'notes.txt')),
      read
    )
    expect(response.status).toBe(404)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('returns 404 for a file the manifest does not list', async () => {
    const response = await handleChatReleaseRequest(
      request(chatReleaseUrl(RELEASE_ID, 'other.mjs')),
      read
    )
    expect(response.status).toBe(404)
  })

  it.each([
    ['an unknown release', chatReleaseUrl('b'.repeat(64), 'chat.mjs')],
    ['a malformed release id', 'quirky-chat-release://release/not-an-id/chat.mjs'],
    ['a wrong host', `quirky-chat-release://other/${RELEASE_ID}/chat.mjs`],
    ['a nested path', `quirky-chat-release://release/${RELEASE_ID}/sub/chat.mjs`],
    ['a traversal attempt', `quirky-chat-release://release/${RELEASE_ID}/..%2Fstate.json`],
    ['a missing file name', `quirky-chat-release://release/${RELEASE_ID}/`]
  ])('returns 404 for %s', async (_label, url) => {
    const response = await handleChatReleaseRequest(request(url), read)
    expect(response.status).toBe(404)
  })

  it('rejects methods other than GET and HEAD', async () => {
    const response = await handleChatReleaseRequest(
      request(chatReleaseUrl(RELEASE_ID, 'chat.mjs'), 'POST'),
      read
    )
    expect(response.status).toBe(405)
  })

  it('returns 404 when the reader throws', async () => {
    const response = await handleChatReleaseRequest(
      request(chatReleaseUrl(RELEASE_ID, 'chat.mjs')),
      async () => {
        throw new Error('disk gone')
      }
    )
    expect(response.status).toBe(404)
  })
})

describe('readStoredReleaseFile', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'chat-release-protocol-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  function storedRelease(): VerifiedChatRelease {
    const entry = Buffer.from('export {}')
    const style = Buffer.from('.a{}')
    const manifest: ChatReleaseManifest = {
      schema: 1,
      id: 'quirky.chat',
      version: '1.0.0',
      contract: 1,
      entry: 'chat.mjs',
      styles: ['chat.css'],
      files: {
        'chat.mjs': { sha256: sha256Hex(entry), bytes: entry.length },
        'chat.css': { sha256: sha256Hex(style), bytes: style.length }
      },
      requires: {},
      builtAt: '2026-12-15T10:00:00.000Z'
    }
    return {
      manifest,
      releaseId: chatReleaseIdFor(manifest, sha256Hex),
      files: new Map([
        ['chat.mjs', entry],
        ['chat.css', style]
      ]),
      signature: Buffer.from('signature').toString('base64')
    }
  }

  it('returns the bytes of a listed file of an installed release', async () => {
    const { releaseId } = await installVerifiedRelease(root, storedRelease())
    const content = await readStoredReleaseFile(root, releaseId, 'chat.mjs')
    expect(content?.toString()).toBe('export {}')
  })

  it('refuses files the manifest does not list, including the store bookkeeping files', async () => {
    const { releaseId } = await installVerifiedRelease(root, storedRelease())
    expect(await readStoredReleaseFile(root, releaseId, 'state.json')).toBeNull()
    expect(await readStoredReleaseFile(root, releaseId, 'manifest.json')).toBeNull()
    expect(await readStoredReleaseFile(root, releaseId, 'signature')).toBeNull()
  })

  it('refuses every file once any file no longer matches its hash', async () => {
    const { releaseId } = await installVerifiedRelease(root, storedRelease())
    await writeFile(join(root, 'releases', releaseId, 'chat.css'), 'tampered')
    expect(await readStoredReleaseFile(root, releaseId, 'chat.mjs')).toBeNull()
  })

  it('returns null for a release that is not installed', async () => {
    expect(await readStoredReleaseFile(root, 'a'.repeat(64), 'chat.mjs')).toBeNull()
  })
})
