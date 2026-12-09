import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
/** Resolve `relPath` under `baseDir` with strict lexical workspace containment. */
export function resolveContainedHostTarget(
  baseDir: string,
  relPath: string
): { hostBaseDir: string; hostPath: string } | null {
  const cleanRel = relPath.replace(/\/+$/, '')
  if (!cleanRel || cleanRel === '.') {
    return null
  }
  const rootAbs = path.resolve(baseDir)
  const targetAbs = path.resolve(rootAbs, cleanRel)
  const rel = path.relative(rootAbs, targetAbs)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null
  }
  return { hostBaseDir: rootAbs, hostPath: targetAbs }
}

async function isBareGitRepoDir(dirPath: string, names: readonly string[]): Promise<boolean> {
  if (!names.includes('HEAD') || !names.includes('objects') || !names.includes('refs')) {
    return false
  }
  try {
    const [headInfo, objInfo, refsInfo] = await Promise.all([
      lstat(path.join(dirPath, 'HEAD')),
      lstat(path.join(dirPath, 'objects')),
      lstat(path.join(dirPath, 'refs'))
    ])
    if (!headInfo.isFile() || !objInfo.isDirectory() || !refsInfo.isDirectory()) {
      return false
    }
    const head = (await readFile(path.join(dirPath, 'HEAD'), 'utf8')).trim()
    return head.startsWith('ref:') || /^[0-9a-f]{40,64}$/.test(head)
  } catch {
    return false
  }
}

export type DirectoryTreeSnapshot = {
  digest: string
  hasBareGitRepo: boolean
}

/**
 * Deterministic SHA-256 fingerprint of a directory tree's structure and per-entry identities
 * (without following symlinks) plus bare-repo detection so post-rename verification detects swaps/additions.
 */
export async function snapshotDirectoryTree(
  hostDirPath: string
): Promise<DirectoryTreeSnapshot | null> {
  try {
    const hash = createHash('sha256')
    let hasBareGitRepo = false
    const walk = async (current: string, relPrefix: string, isRoot: boolean): Promise<boolean> => {
      const info = await lstat(current, { bigint: true })
      if (isRoot && !info.isDirectory()) {
        return false
      }
      // Omit ctimeNs on the root dir because rename() updates the moved directory's ctime when relinking `..`.
      hash.update(
        isRoot
          ? `${relPrefix}\0${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}\n`
          : `${relPrefix}\0${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}\n`
      )
      if (!info.isDirectory()) {
        return true
      }
      const names = (await readdir(current)).toSorted()
      if (!hasBareGitRepo && (await isBareGitRepoDir(current, names))) {
        hasBareGitRepo = true
      }
      for (const name of names) {
        const childRel = relPrefix ? `${relPrefix}/${name}` : name
        if (!(await walk(path.join(current, name), childRel, false))) {
          return false
        }
      }
      return true
    }
    return (await walk(hostDirPath, '', true))
      ? { digest: hash.digest('hex'), hasBareGitRepo }
      : null
  } catch {
    return null
  }
}

export function isHostPathContainedIn(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))
}

/** Fingerprint ancestor `.gitignore` and `.gitattributes` files from `hostRoot` down to `relPath`'s parent. */
export async function snapshotPolicyFilesForPath(
  hostRoot: string,
  relPath: string,
  gitInfoExcludePath?: string | null,
  extraPolicyFiles?: readonly string[]
): Promise<string> {
  const dirs = ['']
  const parts = relPath.replace(/\/+$/, '').split('/')
  let prefix = ''
  for (let i = 0; i + 1 < parts.length; i++) {
    prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]!
    dirs.push(prefix)
  }
  const files: string[] = []
  if (gitInfoExcludePath) {
    files.push(gitInfoExcludePath)
  }
  for (const dir of dirs) {
    const base = dir ? path.join(hostRoot, dir) : hostRoot
    files.push(path.join(base, '.gitignore'), path.join(base, '.gitattributes'))
  }
  if (extraPolicyFiles) {
    for (const file of extraPolicyFiles) {
      if (file) {
        files.push(file)
      }
    }
  }
  const partsOut = await Promise.all(
    files.map(async (file) => {
      try {
        const info = await lstat(file, { bigint: true })
        return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
      } catch {
        return '-'
      }
    })
  )
  return partsOut.join('\0')
}
