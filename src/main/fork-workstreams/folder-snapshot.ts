import { createHash } from 'node:crypto'
import { lstat, open, readFile, readdir, readlink } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_HASHED_FILE_BYTES = 50 * 1024 * 1024
const UNREADABLE = 'unreadable'
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git'])

type IgnoreRule = { negated: boolean; directoryOnly: boolean; anchored: boolean; pattern: RegExp }

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function globToRegExpSource(glob: string): string {
  let source = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (char === '*') {
      if (glob[i + 1] === '*') {
        const slashFollows = glob[i + 2] === '/'
        source += slashFollows ? '(?:.*/)?' : '.*'
        i += slashFollows ? 2 : 1
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return source
}

function parseIgnoreRules(content: string): IgnoreRule[] {
  const rules: IgnoreRule[] = []
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (line === '' || line.startsWith('#')) {
      continue
    }
    const negated = line.startsWith('!')
    if (negated) {
      line = line.slice(1)
    }
    const directoryOnly = line.endsWith('/')
    if (directoryOnly) {
      line = line.slice(0, -1)
    }
    const leadingSlash = line.startsWith('/')
    if (leadingSlash) {
      line = line.slice(1)
    }
    if (line === '') {
      continue
    }
    rules.push({
      negated,
      directoryOnly,
      anchored: leadingSlash || line.includes('/'),
      pattern: new RegExp(`^${globToRegExpSource(line)}$`)
    })
  }
  return rules
}

function isIgnored(rules: IgnoreRule[], relPath: string, isDirectory: boolean): boolean {
  const name = relPath.slice(relPath.lastIndexOf('/') + 1)
  let ignored = false
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory) {
      continue
    }
    if (rule.pattern.test(rule.anchored ? relPath : name)) {
      ignored = !rule.negated
    }
  }
  return ignored
}

async function hashRegularFile(fullPath: string, size: number, mtimeMs: number): Promise<string> {
  if (size > MAX_HASHED_FILE_BYTES) {
    // the metadata fingerprint never reads the file, so open it to fail closed when unreadable
    const handle = await open(fullPath, 'r')
    await handle.close()
    return sha256Hex(`${size}:${mtimeMs}`)
  }
  return sha256Hex(await readFile(fullPath))
}

async function walk(
  root: string,
  relDir: string,
  rules: IgnoreRule[],
  out: Map<string, string>
): Promise<void> {
  const entries = await readdir(join(root, relDir), { withFileTypes: true })
  for (const entry of entries) {
    const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`
    const fullPath = join(root, relPath)
    try {
      const stats = await lstat(fullPath)
      if (stats.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name) || isIgnored(rules, relPath, true)) {
          continue
        }
        try {
          await walk(root, relPath, rules, out)
        } catch {
          out.set(relPath, UNREADABLE)
        }
      } else if (isIgnored(rules, relPath, false)) {
        continue
      } else if (stats.isSymbolicLink()) {
        out.set(relPath, sha256Hex(await readlink(fullPath)))
      } else if (stats.isFile()) {
        out.set(relPath, await hashRegularFile(fullPath, stats.size, stats.mtimeMs))
      }
    } catch {
      out.set(relPath, UNREADABLE)
    }
  }
}

async function readTopLevelIgnoreRules(root: string): Promise<IgnoreRule[]> {
  try {
    return parseIgnoreRules(await readFile(join(root, '.gitignore'), 'utf8'))
  } catch {
    return []
  }
}

/**
 * Maps every non-ignored file under `path` to a content fingerprint so two snapshots can be
 * diffed. Entries that cannot be read are recorded as `unreadable`, so an audit fails closed.
 */
export async function snapshotFolder(path: string): Promise<Map<string, string>> {
  const snapshot = new Map<string, string>()
  await walk(path, '', await readTopLevelIgnoreRules(path), snapshot)
  return snapshot
}

/**
 * Sorted paths that were added, removed or changed between two snapshots. A path that is
 * `unreadable` in either snapshot always counts as changed.
 */
export function diffSnapshots(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed: string[] = []
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const previous = before.get(path)
    const next = after.get(path)
    if (previous !== next || previous === UNREADABLE || next === UNREADABLE) {
      changed.push(path)
    }
  }
  return changed.sort()
}
