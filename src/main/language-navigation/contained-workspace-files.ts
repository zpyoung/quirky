import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  type BigIntStats
} from 'node:fs'
import { posix } from 'node:path'
import { SOURCE_SNAPSHOT_LIMITS } from '../../shared/plugins/source-snapshots'
import { sourcePathExclusion } from '../plugins/source-path-exclusion'

// Published declaration files run past the source limit: lib.dom.d.ts alone is over 2 MiB.
const DEPENDENCY_FILE_BYTES = 8 * 1024 * 1024
/** What each package manager rewrites after an install. */
const INSTALL_MARKERS = [
  '',
  '.modules.yaml',
  '.package-lock.json',
  '.yarn-integrity',
  '.yarn-state.yml'
]

/** `digest` covers the bytes on disk; `text` is what they decode to. */
export type FileVersion = { digest: string; text: string }
/** `signature` is empty for a file that does not exist, `file` null for one that cannot be used. */
type CheckedFile = { signature: string; file: FileVersion | null }

function signatureOf(stats: BigIntStats | null): string {
  return stats ? [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(':') : ''
}

function lstatOf(path: string): BigIntStats | null {
  try {
    return lstatSync(path, { bigint: true })
  } catch {
    return null
  }
}

function inDependencies(relativePath: string): boolean {
  return relativePath.split('/').includes('node_modules')
}

/**
 * The only way the compiler reaches the disk. It sees the listed sources and installed packages of
 * one workspace, both free of links that leave it, and never learns whether anything else exists.
 */
export class ContainedWorkspaceFiles {
  private sources: ReadonlySet<string> = new Set()
  private folders: ReadonlyMap<string, { files: string[]; directories: string[] }> = new Map()
  private readonly known = new Map<string, CheckedFile>()
  private dependencyPaths = new Map<string, string | null>()
  private installation = ''
  private packageFolders: string[] = []
  /** Files already compared with the disk while answering the current question. */
  private readonly checked = new Map<string, CheckedFile>()
  private readonly realFolders = new Map<string, boolean>()
  /** Moves when a file appears or goes away, so earlier import resolutions may be wrong. */
  epoch = 0

  constructor(private readonly root: string) {}

  list(sources: readonly string[]): void {
    this.sources = new Set(sources)
    const folders = new Map<string, { files: Set<string>; directories: Set<string> }>()
    const folderAt = (path: string) => {
      const folder = folders.get(path) ?? { files: new Set(), directories: new Set() }
      folders.set(path, folder)
      return folder
    }
    folderAt('')
    for (const source of sources) {
      let child = source
      let parent = posix.dirname(child)
      folderAt(parent === '.' ? '' : parent).files.add(posix.basename(child))
      while (parent !== '.') {
        child = parent
        parent = posix.dirname(child)
        folderAt(parent === '.' ? '' : parent).directories.add(posix.basename(child))
      }
    }
    this.folders = new Map(
      [...folders].map(([path, { files, directories }]) => [
        path,
        { files: [...files], directories: [...directories] }
      ])
    )
    this.packageFolders = sources
      .filter((source) => posix.basename(source) === 'package.json')
      .map((source) => posix.dirname(source))
    this.dependencyPaths = new Map()
    this.epoch += 1
  }

  /** Starts a question: everything read for it is compared with the disk once more. */
  begin(): void {
    this.checked.clear()
    this.realFolders.clear()
    const installation = [...new Set(['.', ...this.packageFolders])]
      .flatMap((folder) =>
        INSTALL_MARKERS.map((marker) =>
          signatureOf(lstatOf(posix.join(this.root, folder, 'node_modules', marker)))
        )
      )
      .join('\0')
    if (installation !== this.installation) {
      this.installation = installation
      this.dependencyPaths = new Map()
      this.epoch += 1
    }
    // Git goes on listing a deleted file, so the listing alone misses one that went or came back.
    const cameOrWent = [...this.known].some(
      ([path, { file }]) => this.sources.has(path) && (file === null) !== (this.read(path) === null)
    )
    if (cameOrWent) {
      this.epoch += 1
    }
  }

  /** Whether every file read for this question still holds what was read. */
  unchanged(): boolean {
    return [...this.checked].every(
      ([path, { signature }]) => signatureOf(lstatOf(posix.join(this.root, path))) === signature
    )
  }

  /** Where a path really is inside the workspace, or null when it may not be read. */
  resolve(relativePath: string): string | null {
    if (!inDependencies(relativePath)) {
      return this.sources.has(relativePath) ? relativePath : null
    }
    const answered = this.dependencyPaths.get(relativePath)
    if (answered !== undefined) {
      return answered
    }
    const resolved = this.resolveDependency(relativePath)
    this.dependencyPaths.set(relativePath, resolved)
    return resolved
  }

  private resolveDependency(relativePath: string): string | null {
    let target: string
    try {
      target = realpathSync(posix.join(this.root, relativePath))
    } catch {
      return null
    }
    if (!target.startsWith(`${this.root}/`)) {
      return null
    }
    const inside = target.slice(this.root.length + 1)
    if (inDependencies(inside)) {
      const withheld =
        inside.split('/').some((segment) => segment.toLowerCase() === '.git') ||
        sourcePathExclusion(inside) === 'secret'
      return withheld ? null : inside
    }
    // A workspace package linked from node_modules is ordinary source.
    return this.sources.has(inside) || this.folders.has(inside) ? inside : null
  }

  read(relativePath: string): FileVersion | null {
    const path = this.resolve(relativePath)
    if (path === null) {
      return null
    }
    let entry = this.checked.get(path)
    if (!entry) {
      entry = this.compare(path)
      this.checked.set(path, entry)
      this.known.set(path, entry)
    }
    return entry.file
  }

  /** Whether a source is there but cannot be used: too large, not text, or a link. */
  isUnusable(relativePath: string): boolean {
    return this.read(relativePath) === null && !!this.checked.get(relativePath)?.signature
  }

  private compare(path: string): CheckedFile {
    const listed = lstatOf(posix.join(this.root, path))
    const signature = signatureOf(listed)
    const known = this.known.get(path)
    if (known?.file && known.signature === signature) {
      return known
    }
    const limit = inDependencies(path) ? DEPENDENCY_FILE_BYTES : SOURCE_SNAPSHOT_LIMITS.fileBytes
    const usable =
      listed?.isFile() && listed.size <= BigInt(limit) && this.isRealFolder(posix.dirname(path))
    return { signature, file: usable ? this.load(path, signature) : null }
  }

  private load(path: string, signature: string): FileVersion | null {
    try {
      // O_NONBLOCK keeps a file swapped for a pipe from hanging the read.
      const file = openSync(
        posix.join(this.root, path),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
      try {
        const stats = fstatSync(file, { bigint: true })
        if (signatureOf(stats) !== signature) {
          return null
        }
        const bytes = Buffer.alloc(Number(stats.size))
        const read = readSync(file, bytes)
        return read === bytes.length && isUtf8(bytes)
          ? {
              digest: createHash('sha256').update(bytes).digest('hex'),
              text: withoutByteOrderMark(bytes.toString('utf8'))
            }
          : null
      } finally {
        closeSync(file)
      }
    } catch {
      return null
    }
  }

  private isRealFolder(folder: string): boolean {
    if (folder === '.') {
      return true
    }
    const answered = this.realFolders.get(folder)
    if (answered !== undefined) {
      return answered
    }
    const real =
      this.isRealFolder(posix.dirname(folder)) &&
      lstatOf(posix.join(this.root, folder))?.isDirectory() === true
    this.realFolders.set(folder, real)
    return real
  }

  isFolder(relativePath: string): boolean {
    if (this.folders.has(relativePath)) {
      return true
    }
    if (!inDependencies(relativePath)) {
      return false
    }
    const path = this.resolve(relativePath)
    return (
      path !== null &&
      (this.folders.has(path) ||
        statSync(posix.join(this.root, path), { throwIfNoEntry: false })?.isDirectory() === true)
    )
  }

  /** The entries of a folder. Packages list their folders only, which is all resolution needs. */
  entries(relativePath: string): { files: string[]; directories: string[] } {
    const listed = this.folders.get(relativePath)
    if (listed) {
      return listed
    }
    const path = inDependencies(relativePath) ? this.resolve(relativePath) : null
    if (path === null) {
      return { files: [], directories: [] }
    }
    try {
      const names = readdirSync(posix.join(this.root, path))
      return {
        files: [],
        directories: names.filter((name) => this.isFolder(posix.join(relativePath, name)))
      }
    } catch {
      return { files: [], directories: [] }
    }
  }
}

export function withoutByteOrderMark(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text
}
