/** Hashes the quirkyd template and slot files. */
import { createHash, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { QUIRKYD_VERSION, QUIRKYD_VERSION_FILENAME } from '../../shared/quirkyd-artifacts'
import { fileSha256 } from '../node-runtime/pinned-runtime-materializer'

export type ArtifactSource = { filename: string; path: string; executable?: boolean }
export type ExpectedSha256 = { sha256: string; label: string }
export type ArtifactIdentity = {
  fullVersion: string
  sourceHashes: Map<string, string>
}

/** One read of each source yields both its manifest check and the slot identity. */
export async function verifiedArtifactIdentity(
  sources: ArtifactSource[],
  expected: Map<string, ExpectedSha256>
): Promise<ArtifactIdentity> {
  const combined = createHash('sha256')
  const sourceHashes = new Map<string, string>()
  for (const source of sources) {
    const want = expected.get(source.filename)
    if (!want) {
      throw new Error(`Packaged quirkyd template manifest omits ${source.filename}`)
    }
    const actual = await hashSourceInto(source.path, combined)
    if (actual !== want.sha256) {
      throw new Error(
        `${want.label} checksum mismatch: expected ${want.sha256}, got ${actual ?? 'missing'}`
      )
    }
    sourceHashes.set(source.filename, actual)
  }
  const contentDigest = combined.digest('hex').slice(0, 12)
  return { fullVersion: `${QUIRKYD_VERSION}+${contentDigest}`, sourceHashes }
}

/** The file's own digest, also fed into `combined`; null when it cannot be read. */
async function hashSourceInto(path: string, combined: Hash): Promise<string | null> {
  const own = createHash('sha256')
  try {
    for await (const chunk of createReadStream(path)) {
      combined.update(chunk)
      own.update(chunk)
    }
  } catch {
    return null
  }
  return own.digest('hex')
}

export async function isCompleteArtifact(
  dir: string,
  fullVersion: string,
  sources: { filename: string }[],
  sourceHashes: Map<string, string>
): Promise<boolean> {
  try {
    if ((await readFile(join(dir, QUIRKYD_VERSION_FILENAME), 'utf8')).trim() !== fullVersion) {
      return false
    }
    for (const source of sources) {
      if ((await fileSha256(join(dir, source.filename))) !== sourceHashes.get(source.filename)) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}
