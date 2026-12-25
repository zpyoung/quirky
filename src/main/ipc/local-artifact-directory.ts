import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type {
  LocalArtifact,
  LocalArtifactListing,
  LocalArtifactRef,
  LocalArtifactTrashResult
} from '../../shared/local-artifacts'

const BUNDLE_SUFFIX = '.artifact'
const MANIFEST_NAME = 'artifact.json'
const MAX_MANIFEST_BYTES = 4096
const DOCUMENT_TYPES: Partial<Record<string, string>> = {
  '.html': 'HTML',
  '.htm': 'HTML',
  '.md': 'Markdown',
  '.markdown': 'Markdown',
  '.pdf': 'PDF',
  '.txt': 'Text',
  '.csv': 'CSV',
  '.json': 'JSON',
  '.png': 'Image',
  '.jpeg': 'Image',
  '.jpg': 'Image',
  '.gif': 'Image',
  '.svg': 'Image',
  '.webp': 'Image'
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

function isEntryName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.startsWith('.') &&
    !/[\\/\0]/.test(value)
  )
}

function isArtifactRef(value: unknown): value is LocalArtifactRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    'entry' in value &&
    isEntryName(value.entry) &&
    'revision' in value &&
    typeof value.revision === 'string'
  )
}

async function statEntry(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) {
      throw error
    }
    return undefined
  }
}

async function directoryExists(root: string): Promise<boolean> {
  const stat = await statEntry(root)
  if (stat && !stat.isDirectory()) {
    throw new Error('The artifacts folder is not a directory')
  }
  return stat !== undefined
}

export async function ensureLocalArtifactDirectory(root: string): Promise<void> {
  try {
    await mkdir(root, { mode: 0o700 })
  } catch (error) {
    if (!hasCode(error, 'EEXIST') || !(await directoryExists(root))) {
      throw error
    }
  }
}

function revisionOf(stat: Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}`
}

async function readManifest(path: string) {
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR') || hasCode(error, 'ELOOP')) {
      return null
    }
    throw error
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) {
      return null
    }
    const bytes = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read(bytes)
    if (bytesRead !== stat.size || revisionOf(await handle.stat()) !== revisionOf(stat)) {
      return null
    }
    const value: unknown = JSON.parse(bytes.toString('utf8', 0, bytesRead))
    if (
      typeof value !== 'object' ||
      value === null ||
      !('file' in value) ||
      !isEntryName(value.file) ||
      value.file === MANIFEST_NAME
    ) {
      return null
    }
    const type = 'type' in value && typeof value.type === 'string' ? value.type.trim() : ''
    const expiresAt =
      'expiresAt' in value && typeof value.expiresAt === 'string'
        ? Date.parse(value.expiresAt)
        : Number.NaN
    return {
      name: value.file,
      type,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
      revision: revisionOf(stat)
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null
    }
    throw error
  } finally {
    await handle.close()
  }
}

async function readArtifact(root: string, entry: string) {
  const path = join(root, entry)
  const stat = await statEntry(path)
  if (!stat) {
    return null
  }
  if (stat.isFile()) {
    const type = DOCUMENT_TYPES[extname(entry).toLowerCase()]
    return type
      ? {
          path,
          artifact: {
            entry,
            revision: revisionOf(stat),
            name: entry,
            type,
            size: stat.size,
            updatedAt: stat.mtimeMs,
            expiresAt: null
          } satisfies LocalArtifact
        }
      : null
  }
  if (!stat.isDirectory() || !entry.endsWith(BUNDLE_SUFFIX)) {
    return null
  }
  const manifest = await readManifest(join(path, MANIFEST_NAME))
  if (!manifest) {
    return null
  }
  const payloadPath = join(path, manifest.name)
  const payloadStat = await statEntry(payloadPath)
  const type = DOCUMENT_TYPES[extname(manifest.name).toLowerCase()]
  if (!payloadStat?.isFile() || !type) {
    return null
  }
  return {
    path: payloadPath,
    artifact: {
      entry,
      revision: `${revisionOf(stat)}|${manifest.revision}|${revisionOf(payloadStat)}`,
      name: manifest.name,
      type: manifest.type || type,
      size: payloadStat.size,
      updatedAt: payloadStat.mtimeMs,
      expiresAt: manifest.expiresAt
    } satisfies LocalArtifact
  }
}

export async function listLocalArtifacts(root: string): Promise<LocalArtifactListing> {
  const artifacts: LocalArtifact[] = []
  try {
    if (await directoryExists(root)) {
      for (const entry of await readdir(root)) {
        if (isEntryName(entry)) {
          const record = await readArtifact(root, entry)
          if (record) {
            artifacts.push(record.artifact)
          }
        }
      }
    }
    return { status: 'ok', artifacts }
  } catch (error) {
    if (hasCode(error, 'EACCES') || hasCode(error, 'EPERM')) {
      return { status: 'permission-denied' }
    }
    throw error
  }
}

/** The artifact as it is now, whichever revision that is. */
export async function currentLocalArtifact(root: string, entry: string) {
  return isEntryName(entry) && (await directoryExists(root)) ? readArtifact(root, entry) : null
}

export async function resolveLocalArtifact(root: string, ref: unknown) {
  if (!isArtifactRef(ref)) {
    return null
  }
  const record = await currentLocalArtifact(root, ref.entry)
  return record?.artifact.revision === ref.revision ? record : null
}

export async function trashLocalArtifacts(
  root: string,
  refs: readonly unknown[],
  trashItem: (path: string) => Promise<void>
): Promise<LocalArtifactTrashResult> {
  let deleted = 0
  for (const ref of refs) {
    try {
      const record = await resolveLocalArtifact(root, ref)
      if (!record) {
        return { deleted, failure: 'changed' }
      }
      await trashItem(join(root, record.artifact.entry))
      deleted += 1
    } catch {
      return { deleted, failure: 'trash-failed' }
    }
  }
  return { deleted, failure: null }
}
