import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chatReleaseIdFor,
  type ChatReleaseManifest
} from '../../shared/chat-plugin/chat-release-manifest'
import {
  chatReleaseRoot,
  installVerifiedRelease,
  pruneReleases,
  readStoredRelease
} from './chat-release-store'
import type { VerifiedChatRelease } from './chat-release-verify'

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function verifiedRelease(version: string, entrySource = 'export {}'): VerifiedChatRelease {
  const entry = Buffer.from(entrySource)
  const style = Buffer.from('.chat{}')
  const manifest: ChatReleaseManifest = {
    schema: 1,
    id: 'quirky.chat',
    version,
    contract: 1,
    entry: 'chat.mjs',
    styles: ['chat.css'],
    files: {
      'chat.mjs': { sha256: sha256Hex(entry), bytes: entry.length },
      'chat.css': { sha256: sha256Hex(style), bytes: style.length }
    },
    requires: { react: ['*'] },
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

describe('chat release store', () => {
  let userData: string
  let root: string

  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'chat-release-store-'))
    root = chatReleaseRoot(userData)
  })

  afterEach(async () => {
    await rm(userData, { recursive: true, force: true })
  })

  const releaseDir = (releaseId: string) => join(root, 'releases', releaseId)

  it('keeps releases under chat-releases in the user data directory', () => {
    expect(root).toBe(join(userData, 'chat-releases'))
  })

  it('installs manifest, signature and files, and reads them back', async () => {
    const verified = verifiedRelease('1.0.0')
    const ref = await installVerifiedRelease(root, verified)
    expect(ref).toEqual({ releaseId: verified.releaseId, version: '1.0.0' })
    expect((await readdir(releaseDir(ref.releaseId))).sort()).toEqual([
      'chat.css',
      'chat.mjs',
      'manifest.json',
      'signature'
    ])
    expect(await readFile(join(releaseDir(ref.releaseId), 'chat.mjs'), 'utf8')).toBe('export {}')
    expect((await readStoredRelease(root, ref.releaseId))?.manifest).toEqual(verified.manifest)
  })

  it('leaves no temp directory behind after an install', async () => {
    await installVerifiedRelease(root, verifiedRelease('1.0.0'))
    const names = await readdir(join(root, 'releases'))
    expect(names.filter((name) => name.startsWith('.tmp-'))).toEqual([])
  })

  it('reuses an existing directory that still hashes cleanly', async () => {
    const verified = verifiedRelease('1.0.0')
    await installVerifiedRelease(root, verified)
    const marker = join(releaseDir(verified.releaseId), 'marker')
    await writeFile(marker, 'kept')
    await installVerifiedRelease(root, verified)
    expect(await readFile(marker, 'utf8')).toBe('kept')
  })

  it('replaces an existing directory whose file was altered', async () => {
    const verified = verifiedRelease('1.0.0')
    await installVerifiedRelease(root, verified)
    const entry = join(releaseDir(verified.releaseId), 'chat.mjs')
    await writeFile(entry, 'tampered!')
    expect(await readStoredRelease(root, verified.releaseId)).toBeNull()
    await installVerifiedRelease(root, verified)
    expect(await readFile(entry, 'utf8')).toBe('export {}')
    expect(await readStoredRelease(root, verified.releaseId)).not.toBeNull()
  })

  it('returns null when a file is missing, resized or the release is unknown', async () => {
    const verified = verifiedRelease('1.0.0')
    await installVerifiedRelease(root, verified)
    const style = join(releaseDir(verified.releaseId), 'chat.css')
    await writeFile(style, '.chat{}extra')
    expect(await readStoredRelease(root, verified.releaseId)).toBeNull()
    await rm(style)
    expect(await readStoredRelease(root, verified.releaseId)).toBeNull()
    expect(await readStoredRelease(root, 'f'.repeat(64))).toBeNull()
  })

  it('returns null when the stored manifest no longer hashes to the release id', async () => {
    const verified = verifiedRelease('1.0.0')
    await installVerifiedRelease(root, verified)
    const manifestPath = join(releaseDir(verified.releaseId), 'manifest.json')
    const edited = { ...verified.manifest, version: '9.9.9' }
    await writeFile(manifestPath, JSON.stringify(edited))
    expect(await readStoredRelease(root, verified.releaseId)).toBeNull()
  })

  it('refuses release ids that could leave the releases directory', async () => {
    expect(await readStoredRelease(root, '../state')).toBeNull()
    const verified = { ...verifiedRelease('1.0.0'), releaseId: '../escape' }
    await expect(installVerifiedRelease(root, verified)).rejects.toThrow()
  })

  it('prunes releases outside the keep set and stale temp directories', async () => {
    const kept = await installVerifiedRelease(root, verifiedRelease('1.0.0'))
    const dropped = await installVerifiedRelease(
      root,
      verifiedRelease('1.1.0', 'export const a = 1')
    )
    const stale = join(root, 'releases', '.tmp-stale')
    await mkdir(stale, { recursive: true })
    const old = new Date(Date.now() - 11 * 60 * 1000)
    await utimes(stale, old, old)
    await pruneReleases(root, new Set([kept.releaseId]))
    expect(await readdir(join(root, 'releases'))).toEqual([kept.releaseId])
    expect(await readStoredRelease(root, dropped.releaseId)).toBeNull()
    expect(await readStoredRelease(root, kept.releaseId)).not.toBeNull()
  })

  it('keeps a recent temp directory that a concurrent install may still be writing', async () => {
    const live = join(root, 'releases', '.tmp-live')
    await mkdir(live, { recursive: true })
    await pruneReleases(root, new Set())
    expect(await readdir(join(root, 'releases'))).toEqual(['.tmp-live'])
  })

  it('prunes nothing when the store does not exist yet', async () => {
    await expect(pruneReleases(root, new Set())).resolves.toBeUndefined()
  })
})
