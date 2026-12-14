import { createHash } from 'node:crypto'
import {
  createReadStream,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statfsSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { digest } from '../profile.mjs'
import { upgradePrivateCopy } from './backfill.mjs'

export function ensureRoom(directory, size, quota) {
  const { bavail, bsize } = statfsSync(directory)
  if (!Number.isSafeInteger(size) || size > quota || size > bavail * bsize) {
    throw new Error('Insufficient space or quota')
  }
}

function directoryEntries(path) {
  if (!lstatSync(path).isDirectory()) {
    throw new Error('Expected a directory')
  }
  return readdirSync(path).sort()
}

export function yamlFiles(root, destination, limit = Infinity) {
  const workflowRoot = join(root, 'workflows')
  const files = []
  let size = 0
  if (!existsSync(workflowRoot)) {
    return { files, size }
  }
  for (const name of directoryEntries(workflowRoot)) {
    const path = join(workflowRoot, name)
    if (lstatSync(path).isFile() && !/\.ya?ml$/i.test(name)) {
      continue
    }
    for (const filename of directoryEntries(path)) {
      if (!/\.ya?ml$/i.test(filename)) {
        continue
      }
      const file = join(path, filename)
      const stat = lstatSync(file)
      size += stat.size
      if (!stat.isFile() || size > limit || stat.size > 16 * 1024 * 1024) {
        throw new Error('Invalid or oversized workflow file')
      }
      const content = readFileSync(file)
      new TextDecoder('utf-8', { fatal: true }).decode(content)
      const relative = join('workflows', name, filename)
      files.push({ relative, hash: digest(content) })
      if (destination) {
        mkdirSync(join(destination, 'workflows', name), { recursive: true })
        writeFileSync(join(destination, relative), content, {
          flag: 'wx',
          mode: 0o600,
          flush: true
        })
      }
    }
  }
  return { files, size }
}

export async function fingerprint(root, files) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(join(root, 'issues.db'))) {
    hash.update(chunk)
  }
  return digest(JSON.stringify([hash.digest('hex'), files]))
}

export async function withSnapshot(profile, scratch, quota, work) {
  const source = join(profile, 'issues')
  const path = join(source, 'issues.db')
  const original = lstatSync(path)
  if (!lstatSync(source).isDirectory() || !original.isFile()) {
    throw new Error('Missing source')
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const file = lstatSync(path + suffix, { throwIfNoEntry: false })
    if (file && !file.isFile()) {
      throw new Error('Invalid sidecar')
    }
  }
  const guard = new DatabaseSync(path)
  try {
    guard.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE')
    const version = guard.prepare('PRAGMA user_version').get().user_version
    if (version !== 1 && version !== 2) {
      throw new Error('Unsupported schema version')
    }
    const size =
      guard.prepare('PRAGMA page_count').get().page_count *
      guard.prepare('PRAGMA page_size').get().page_size
    ensureRoom(scratch, size * 4, quota)
    const root = join(scratch, 'backup')
    mkdirSync(root)
    const reader = new DatabaseSync(path, { readOnly: true })
    try {
      await backup(reader, join(root, 'issues.db'))
    } finally {
      reader.close()
    }
    const yaml = yamlFiles(source, root, Math.floor((quota - size * 4) / 2))
    ensureRoom(scratch, size * 3 + yaml.size, quota)
    const id = await fingerprint(root, yaml.files)
    const working = join(scratch, 'normalized.db')
    copyFileSync(join(root, 'issues.db'), working)
    const normalized = new DatabaseSync(working)
    try {
      normalized.exec('PRAGMA trusted_schema=OFF')
      if (
        normalized
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger') OR sql LIKE 'CREATE VIRTUAL%'"
          )
          .get()
      ) {
        throw new Error('Unexpected schema')
      }
      if (version === 1) {
        upgradePrivateCopy(normalized)
      }
      return await work({
        root,
        normalized,
        version,
        id,
        files: yaml.files,
        checkSource() {
          // The SQLite reservation belongs to the opened file. A replacement at
          // the original path would escape that reservation.
          const current = lstatSync(path)
          if (!current.isFile() || current.dev !== original.dev || current.ino !== original.ino) {
            throw new Error('Source database replaced')
          }
          if (JSON.stringify(yamlFiles(source).files) !== JSON.stringify(yaml.files)) {
            throw new Error('Workflow files changed')
          }
        }
      })
    } finally {
      normalized.close()
    }
  } finally {
    guard.close()
  }
}
