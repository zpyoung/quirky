import { copyFile, lstat, mkdir, readdir, realpath, stat, symlink } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { gitExecFileAsync } from '../git/runner'
import { ensureContainedPath } from './snapshot-contained-path'

const DEPENDENCY_FOLDERS = new Set(['node_modules', '.venv', 'venv'])
// Tool caches are written during a check, so each snapshot makes its own.
const UNLINKED_CACHES = new Set(['.cache', '.tmp', '.vite', '.vite-temp', '.vitest'])

type Roots = { source: string; snapshot: string }

async function lstatIfPresent(path: string) {
  return lstat(path).catch(() => null)
}

/** A link into the repo's own packages must resolve to the snapshot's copy, not the live one. */
async function dependencyTarget(roots: Roots, entry: string): Promise<string> {
  const real = await realpath(entry).catch(() => null)
  if (real) {
    const inside = relative(roots.source, real)
    const parts = inside.split(sep)
    if (parts[0] !== '..' && !parts.some((part) => DEPENDENCY_FOLDERS.has(part))) {
      // Left dangling when the snapshot lacks it: the live source must not stand in.
      return join(roots.snapshot, inside)
    }
  }
  return entry
}

// Why per entry: a linked folder resolves workspace packages live, takes new writes, and isn't
// matched by a `name/` ignore rule.
async function mirrorEntries(roots: Roots, from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (UNLINKED_CACHES.has(entry.name)) {
      continue
    }
    const source = join(from, entry.name)
    const destination = join(to, entry.name)
    if (entry.isDirectory() && (entry.name === '.bin' || entry.name.startsWith('@'))) {
      await mirrorEntries(roots, source, destination)
    } else if (!(await lstatIfPresent(destination))) {
      // Git doesn't follow a linked .gitignore, and some virtualenvs ignore only themselves.
      await (entry.name === '.gitignore'
        ? copyFile(source, destination)
        : symlink(await dependencyTarget(roots, source), destination))
    }
  }
}

/** Gives a snapshot the checkout's ignored dependency folders, which a worktree doesn't have. */
export async function linkSnapshotDependencies(
  sourcePath: string,
  snapshotPath: string,
  timeout: number
): Promise<void> {
  const listed = await gitExecFileAsync(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
    { cwd: sourcePath, timeout }
  )
  const roots = { source: await realpath(sourcePath), snapshot: await realpath(snapshotPath) }
  for (const listedPath of listed.stdout.split('\0')) {
    const path = listedPath.replace(/\/$/, '')
    const name = path.slice(path.lastIndexOf('/') + 1)
    if (!DEPENDENCY_FOLDERS.has(name)) {
      continue
    }
    const source = join(roots.source, path)
    // A dangling link is no dependency.
    if (!(await stat(source).catch(() => null))?.isDirectory()) {
      continue
    }
    const destination = await ensureContainedPath(roots.snapshot, path)
    // A tracked file or link of that name stays as the commit has it.
    if ((await lstatIfPresent(destination))?.isDirectory() !== false) {
      await mirrorEntries(roots, source, destination)
    }
  }
}
