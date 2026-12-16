import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  chatReleaseIdFor,
  parseChatReleaseManifest,
  type ChatReleaseManifest
} from '../../shared/chat-plugin/chat-release-manifest'
import type { ChatReleaseRef } from '../../shared/chat-plugin/chat-release-status'
import type { VerifiedChatRelease } from './chat-release-verify'

const RELEASE_ID_PATTERN = /^[0-9a-f]{64}$/
const TEMP_DIR_PREFIX = '.tmp-'
// younger temp directories may belong to an install that is still writing
const TEMP_DIR_MIN_AGE_MS = 10 * 60 * 1000
const MANIFEST_FILE = 'manifest.json'
const SIGNATURE_FILE = 'signature'

export function chatReleaseRoot(userData: string): string {
  return join(userData, 'chat-releases')
}

function releasesDir(root: string): string {
  return join(root, 'releases')
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Re-hashes every file of a stored release against its manifest. Returns null when the directory is
 * missing, the manifest is unreadable or doesn't hash to the id, or any file is absent or altered.
 */
export async function readStoredRelease(
  root: string,
  releaseId: string
): Promise<{ manifest: ChatReleaseManifest } | null> {
  if (!RELEASE_ID_PATTERN.test(releaseId)) {
    return null
  }
  const dir = join(releasesDir(root), releaseId)
  try {
    const manifest = parseChatReleaseManifest(
      JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8'))
    )
    if (chatReleaseIdFor(manifest, sha256Hex) !== releaseId) {
      return null
    }
    for (const [name, record] of Object.entries(manifest.files)) {
      const content = await readFile(join(dir, name))
      if (content.length !== record.bytes || sha256Hex(content) !== record.sha256) {
        return null
      }
    }
    return { manifest }
  } catch {
    return null
  }
}

/**
 * Writes a verified release to `<root>/releases/<releaseId>` through a temp directory and a rename,
 * so a reader never sees a partial release. A same-id directory is reused only if it re-hashes cleanly.
 */
export async function installVerifiedRelease(
  root: string,
  verified: VerifiedChatRelease
): Promise<ChatReleaseRef> {
  const { releaseId, manifest } = verified
  if (!RELEASE_ID_PATTERN.test(releaseId)) {
    throw new Error('Invalid chat release id')
  }
  if (
    Object.keys(manifest.files).some((name) => name === MANIFEST_FILE || name === SIGNATURE_FILE)
  ) {
    throw new Error('Chat release file name is reserved')
  }
  const ref = { releaseId, version: manifest.version }
  if (await readStoredRelease(root, releaseId)) {
    return ref
  }
  const parent = releasesDir(root)
  const target = join(parent, releaseId)
  const temp = join(parent, `${TEMP_DIR_PREFIX}${releaseId}-${randomUUID()}`)
  await mkdir(temp, { recursive: true })
  try {
    await writeFile(join(temp, MANIFEST_FILE), JSON.stringify(manifest))
    await writeFile(join(temp, SIGNATURE_FILE), verified.signature)
    for (const [name, content] of verified.files) {
      await writeFile(join(temp, name), content)
    }
    // a directory that failed re-hashing is damaged, so it is replaced
    await rm(target, { recursive: true, force: true })
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { recursive: true, force: true }).catch(() => {})
    if (await readStoredRelease(root, releaseId)) {
      return ref
    }
    throw error
  }
  return ref
}

/** Removes every stored release not in `keep`, plus temp directories left by installs interrupted over 10 minutes ago. */
export async function pruneReleases(root: string, keep: ReadonlySet<string>): Promise<void> {
  let names: string[]
  try {
    names = await readdir(releasesDir(root))
  } catch {
    return
  }
  await Promise.all(
    names
      .filter((name) => !keep.has(name))
      .map(async (name) => {
        const path = join(releasesDir(root), name)
        if (name.startsWith(TEMP_DIR_PREFIX) && (await isRecentlyModified(path))) {
          return
        }
        await rm(path, { recursive: true, force: true })
      })
  )
}

async function isRecentlyModified(path: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(path)).mtimeMs < TEMP_DIR_MIN_AGE_MS
  } catch {
    return false
  }
}
