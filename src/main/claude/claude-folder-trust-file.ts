import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  renameSync
} from 'node:fs'
import { normalize, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { lock } from 'proper-lockfile'
import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'
import { createClaudeGlobalConfig } from './claude-global-config-creation'

export type ClaudeFolderTrustOutcome =
  | 'granted'
  | 'unchanged'
  | 'missing-config'
  | 'locked'
  | 'unreadable'

type ClaudeConfigEnv = {
  CLAUDE_CONFIG_DIR?: string
  CLAUDE_CODE_CUSTOM_OAUTH_URL?: string
}

// Why: Quirky must never break a lock — a held one means "skip and let Claude ask".
// Large enough that proper-lockfile never judges it stale, small enough that its
// half-stale refresh timer stays inside setTimeout's 32-bit range.
const NEVER_STALE_MS = 2 ** 30
const LOCK_RETRIES = { retries: 4, factor: 2, minTimeout: 50, maxTimeout: 250 }
// Why: concurrent updates in one process retry the file lock in lockstep, so a launch burst
// would lose most of them to `locked`; queue them so only Claude itself contends for the lock.
const updateQueueByConfigFile = new Map<string, Promise<void>>()

/** Claude looks up NFC `path.normalize` output. */
export function toClaudeTrustKey(folderPath: string): string {
  return normalize(folderPath.normalize('NFC'))
}

/**
 * Mirrors Claude Code's global config lookup: a legacy `<configDir>/.config.json`
 * wins, otherwise `.claude.json` sits in `CLAUDE_CONFIG_DIR` or the home directory.
 */
export function resolveClaudeGlobalConfigFile(args: {
  env: ClaudeConfigEnv
  homeDir: string
  exists: (filePath: string) => boolean
}): string {
  const legacyDir = (args.env.CLAUDE_CONFIG_DIR ?? join(args.homeDir, '.claude')).normalize('NFC')
  const legacyFile = join(legacyDir, '.config.json')
  if (args.exists(legacyFile)) {
    return legacyFile
  }
  const suffix = args.env.CLAUDE_CODE_CUSTOM_OAUTH_URL ? '-custom-oauth' : ''
  return join(args.env.CLAUDE_CONFIG_DIR || args.homeDir, `.claude${suffix}.json`)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type ClaudeGlobalConfigChange =
  | { kind: 'unchanged' }
  | { kind: 'refuse' }
  | { kind: 'changed'; config: Record<string, unknown> }

export function applyClaudeFolderTrust(
  config: Record<string, unknown>,
  folderKeys: readonly string[]
): ClaudeGlobalConfigChange {
  if (config.projects !== undefined && !isPlainObject(config.projects)) {
    return { kind: 'refuse' }
  }
  const projects: Record<string, unknown> = { ...config.projects }
  const alreadyTrusted = folderKeys.some((key) => {
    const entry = projects[key]
    return isPlainObject(entry) && entry.hasTrustDialogAccepted === true
  })
  if (alreadyTrusted) {
    return { kind: 'unchanged' }
  }
  for (const key of folderKeys) {
    const entry = projects[key]
    projects[key] = isPlainObject(entry)
      ? { ...entry, hasTrustDialogAccepted: true }
      : { hasTrustDialogAccepted: true }
  }
  return { kind: 'changed', config: { ...config, projects } }
}

function isMissingFileError(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

type ConfigTarget = { kind: 'file'; path: string } | { kind: 'missing' } | { kind: 'unreadable' }

/** Resolves a symlinked config to its target so the rename keeps the link intact. */
function resolveConfigTarget(configFile: string): ConfigTarget {
  try {
    const entry = lstatSync(configFile)
    const path = entry.isSymbolicLink() ? realpathSync(configFile) : configFile
    return statSync(path).isFile() ? { kind: 'file', path } : { kind: 'unreadable' }
  } catch (error) {
    return { kind: isMissingFileError(error) ? 'missing' : 'unreadable' }
  }
}

/** Reads the config behind `target`, or says why it cannot be rewritten. */
function readConfigAt(
  target: ConfigTarget
): { path: string; config: Record<string, unknown> } | 'missing-config' | 'unreadable' {
  if (target.kind === 'missing') {
    return 'missing-config'
  }
  if (target.kind === 'unreadable') {
    return 'unreadable'
  }
  const config = readConfigObject(target.path)
  return config ? { path: target.path, config } : 'unreadable'
}

function readConfigObject(target: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(target, 'utf-8'))
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

type ReplacementFile = { target: string; path: string }

/**
 * Creates an empty file beside `target` that already has `target`'s permission bits, so
 * renaming it over `target` can never widen them.
 */
async function createReplacementFile(target: string): Promise<ReplacementFile> {
  const path = `${target}.quirky-trust-${randomUUID()}.tmp`
  try {
    const mode = statSync(target).mode & 0o777
    writeFileSync(path, '', { flag: 'wx', mode })
    // Why: umask may narrow the requested mode; the replacement must match the original exactly.
    chmodSync(path, mode)
  } catch (error) {
    rmSync(path, { force: true })
    throw error
  }
  return { target, path }
}

function replaceConfig(replacement: ReplacementFile, config: Record<string, unknown>): void {
  // Why r+: reopening without create/truncate keeps the mode the replacement was given.
  writeFileSync(replacement.path, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: 'utf-8',
    flag: 'r+'
  })
  renameSync(replacement.path, replacement.target)
}

/** Sets `projects[<folder>].hasTrustDialogAccepted` in Claude's global config. */
export async function grantClaudeFolderTrust(args: {
  configFile: string
  folderKeys: readonly string[]
}): Promise<ClaudeFolderTrustOutcome> {
  const outcome = await updateClaudeGlobalConfig(
    args.configFile,
    (config) => applyClaudeFolderTrust(config, args.folderKeys),
    { createMissing: true }
  )
  return outcome === 'updated' ? 'granted' : outcome
}

export type ClaudeGlobalConfigUpdateOutcome =
  | Exclude<ClaudeFolderTrustOutcome, 'granted'>
  | 'updated'

/**
 * Quirky's one writer of a Claude global config. Creates a missing file only when asked to, never
 * breaks Claude's lock, and never rewrites a file it could not read and parse. `change` must be
 * pure: it runs once to plan and again under the lock.
 */
export function updateClaudeGlobalConfig(
  configFile: string,
  change: (config: Record<string, unknown>) => ClaudeGlobalConfigChange,
  options?: { createMissing?: boolean }
): Promise<ClaudeGlobalConfigUpdateOutcome> {
  return runKeyedSerializedOperation(updateQueueByConfigFile, configFile, () =>
    updateClaudeGlobalConfigNow({ configFile, change, createMissing: options?.createMissing })
  )
}

async function updateClaudeGlobalConfigNow(args: {
  configFile: string
  change: (config: Record<string, unknown>) => ClaudeGlobalConfigChange
  createMissing?: boolean
}): Promise<ClaudeGlobalConfigUpdateOutcome> {
  const probe = readConfigAt(resolveConfigTarget(args.configFile))
  const seed = probe === 'missing-config' && args.createMissing ? args.change({}) : null
  if (seed?.kind === 'changed') {
    const created = await createClaudeGlobalConfig(args.configFile, seed.config)
    return created === 'exists'
      ? updateClaudeGlobalConfigNow({ ...args, createMissing: false })
      : created
  }
  if (typeof probe === 'string') {
    return probe
  }
  // Why: most launches need nothing, so skip Claude's lock unless a write is due.
  const planned = args.change(probe.config).kind
  if (planned !== 'changed') {
    return planned === 'refuse' ? 'unreadable' : 'unchanged'
  }

  // Why before the lock: Claude's lock should stay held only for the synchronous read → rename
  // below.
  const replacement = await createReplacementFile(probe.path)
  try {
    let release: () => Promise<void>
    try {
      release = await lock(args.configFile, {
        // Why: Claude locks the literal `<file>.lock`, not a realpath'd one.
        lockfilePath: `${args.configFile}.lock`,
        realpath: false,
        stale: NEVER_STALE_MS,
        retries: LOCK_RETRIES,
        onCompromised: () => {}
      })
    } catch {
      return 'locked'
    }
    try {
      // Why: read → rename stays synchronous so Quirky's own synchronous auth writer to
      // this file cannot interleave and lose an update.
      const current = readConfigAt(resolveConfigTarget(args.configFile))
      if (typeof current === 'string') {
        return current
      }
      // Why: a link retargeted since the replacement copied its mode means Claude asks.
      if (current.path !== replacement.target) {
        return 'unreadable'
      }
      const change = args.change(current.config)
      if (change.kind === 'refuse') {
        return 'unreadable'
      }
      if (change.kind === 'unchanged') {
        return 'unchanged'
      }
      replaceConfig(replacement, change.config)
      return 'updated'
    } finally {
      await release().catch(() => {})
    }
  } finally {
    // Why: a no-op after the rename; otherwise the unused replacement must not linger.
    rmSync(replacement.path, { force: true })
  }
}

/** Keys for `workspacePath` as Claude will see it: the given and realpath'd forms. */
export function claudeTrustKeysForHostPath(workspacePath: string): string[] {
  const forms = [resolve(workspacePath)]
  try {
    forms.push(realpathSync.native(workspacePath))
  } catch {
    // The resolved form alone still matches an unsymlinked path.
  }
  return [...new Set(forms.map(toClaudeTrustKey))]
}

export type ClaudeTrustConfigTarget = {
  configFile: string
}

/** The config file a local Claude will read. */
export function resolveLocalClaudeTrustConfig(args: {
  /** The final spawn env layered over this process's env. */
  env: Record<string, string | undefined>
}): ClaudeTrustConfigTarget {
  return {
    configFile: resolveClaudeGlobalConfigFile({
      env: args.env,
      homeDir: args.env.HOME || homedir(),
      exists: existsSync
    })
  }
}

/** Grants trust for `workspacePath` in the config `target` names. */
export async function grantClaudeWorkspaceTrust(
  target: ClaudeTrustConfigTarget,
  workspacePath: string
): Promise<ClaudeFolderTrustOutcome> {
  return grantClaudeFolderTrust({
    configFile: target.configFile,
    folderKeys: claudeTrustKeysForHostPath(workspacePath)
  })
}
