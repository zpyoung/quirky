import { access, constants as fsConstants, stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export type ResolveCommandOptions = {
  /** Env whose PATH to search. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
  /** Folder that relative PATH entries are read against. */
  cwd?: string
  /** Stop after this many matches; defaults to the complete list. */
  maxResults?: number
}

type LocalCommandSelection = {
  scope: string
  selected?: { binary: string; stamp: string }
}

const localCommandSelections = new Map<string, LocalCommandSelection>()

function selectionScope(options: ResolveCommandOptions): string {
  const env = options.env ?? process.env
  const pathValue = env.PATH ?? ''
  const needsCwd = pathValue.split(':').some((dir) => !path.posix.isAbsolute(dir))
  return JSON.stringify([
    pathValue,
    env.HOME,
    homedir(),
    needsCwd ? (options.cwd ?? process.cwd()) : null
  ])
}

function commandFileStamp(stats: Stats): string {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs, stats.mode].join(':')
}

/** Publish only a successful version probe; a newer probe supersedes an older one. */
export function beginLocalCommandSelection(
  command: string
): (binary: string | null) => Promise<void> {
  if (command !== 'gh' && command !== 'glab') {
    return async () => {}
  }
  const scope = selectionScope({})
  const previous = localCommandSelections.get(command)
  const selection: LocalCommandSelection = {
    scope,
    selected: previous?.scope === scope ? previous.selected : undefined
  }
  localCommandSelections.set(command, selection)
  return async (binary) => {
    if (localCommandSelections.get(command) !== selection) {
      return
    }
    if (binary === null || !path.isAbsolute(binary)) {
      delete selection.selected
      return
    }
    try {
      const stats = await stat(binary)
      if (localCommandSelections.get(command) === selection) {
        selection.selected = stats.isFile() ? { binary, stamp: commandFileStamp(stats) } : undefined
      }
    } catch {
      // A binary removed during the probe must not become the runtime selection.
      if (localCommandSelections.get(command) === selection) {
        delete selection.selected
      }
    }
  }
}

/** Native execution reuses preflight's selection without probing or replaying the operation. */
export async function resolveSelectedLocalCommand(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string> {
  for (;;) {
    const selection = localCommandSelections.get(command)
    if (!selection?.selected || selection.scope !== selectionScope(options)) {
      return command
    }
    const { selected } = selection
    const stats = await stat(selected.binary).catch(() => null)
    const current = localCommandSelections.get(command)
    if (current?.selected !== selected) {
      continue
    }
    if (stats && commandFileStamp(stats) === selected.stamp) {
      return selected.binary
    }
    delete current.selected
    return command
  }
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    // Why: stat (not lstat) so symlinked CLIs resolve to their real target.
    const stats = await stat(candidate)
    if (stats.isDirectory()) {
      // Why: PATH dirs carry the search/exec bit; reject them like `[ ! -d ]`.
      return false
    }
    await access(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve whether `command` is an executable on PATH using only `node:fs`
 * — zero `where`/`which` subprocess spawns. Mirrors the canonical
 * which(1) lookup, including the current preflight quirk that only
 * counts matches which resolve to an ABSOLUTE path (so relative PATH entries
 * and relative command paths stay not-found, exactly as before).
 *
 * Stops at the first match; use {@link listLocalCommandPaths} when the rest of
 * the PATH matters too.
 */
export async function isCommandOnLocalPath(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<boolean> {
  return (await findLocalCommandPaths(command, options, true)).length > 0
}

/** The absolute path `isCommandOnLocalPath` found, or null. */
export async function resolveCommandOnLocalPath(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string | null> {
  return (await findLocalCommandPaths(command, options, true))[0] ?? null
}

/** Ordered, deduplicated candidates, including executable shims that may fail to run. */
export async function listLocalCommandPaths(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string[]> {
  return findLocalCommandPaths(command, options, false)
}

async function findLocalCommandPaths(
  command: string,
  options: ResolveCommandOptions,
  stopAtFirst: boolean
): Promise<string[]> {
  if (!command) {
    return []
  }
  const env = options.env ?? process.env
  // Why: a slash short-circuits PATH (resolve the command directly), matching which(1).
  const searchDirs = command.includes('/') ? [''] : (env.PATH ?? '').split(':')

  const found: string[] = []
  const seen = new Set<string>()
  for (const dir of searchDirs) {
    const candidate = path.posix.join(dir, command)
    // Why: only absolute resolutions count.
    if (!path.posix.isAbsolute(candidate) || seen.has(candidate)) {
      continue
    }
    seen.add(candidate)
    if (await isExecutableFile(candidate)) {
      found.push(candidate)
      if (stopAtFirst || found.length >= (options.maxResults ?? Infinity)) {
        return found
      }
    }
  }
  return found
}
