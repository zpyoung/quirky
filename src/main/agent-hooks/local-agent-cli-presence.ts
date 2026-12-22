import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentHookTarget } from '../../shared/agent-hook-types'
import {
  extractExecutableToken,
  hasPathSeparatorToken,
  isSafeExecutableBasename
} from '../../shared/managed-agent-command-token'
import type { ManagedAgentHookTarget } from '../../shared/managed-agent-hook-targets'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { hydrateShellPath, mergePathSegments } from '../startup/hydrate-shell-path'

export type LocalCliPresenceState = 'found' | 'missing' | 'unknown'
export type LocalCliPresenceByAgent = Partial<
  Record<
    AgentHookTarget,
    { state: 'found'; executablePath: string } | { state: Exclude<LocalCliPresenceState, 'found'> }
  >
>

type FileProbe = {
  isExecutableFile: (filePath: string) => Promise<boolean>
}

type HydrationResult =
  | { ok: true; segments: string[] }
  | { ok: false; segments: []; failureReason?: string }

type DetectOptions = {
  pathEnv?: string
  fileProbe?: FileProbe
  hydratePath?: () => Promise<HydrationResult>
  shouldHydrateShellPath?: boolean
  homeDir?: string
}

type CommandOverrideSettings = Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const fileStat = await stat(filePath)
    if (!fileStat.isFile()) {
      return false
    }
    await access(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function pathEntries(pathEnv: string): string[] {
  return [...new Set(pathEnv.split(path.delimiter).filter(Boolean))]
}

function overrideTokenForAgent(
  settings: CommandOverrideSettings,
  target: ManagedAgentHookTarget
): string | null {
  return extractExecutableToken(settings?.agentCmdOverrides?.[target.tuiAgent])
}

function expandHomePathToken(token: string, homeDir: string): string {
  if (token === '~') {
    return homeDir
  }
  if (token.startsWith('~/')) {
    return path.join(homeDir, token.slice(2))
  }
  return token
}

async function probePathCandidate(
  candidate: string,
  dirs: readonly string[],
  fileProbe: FileProbe
): Promise<string | null> {
  if (!isSafeExecutableBasename(candidate)) {
    return null
  }
  for (const dir of dirs) {
    const executablePath = path.join(dir, candidate)
    if (await fileProbe.isExecutableFile(executablePath)) {
      return executablePath
    }
  }
  return null
}

async function maybeHydrateShellPath(options: DetectOptions): Promise<void> {
  if (options.shouldHydrateShellPath) {
    await hydrateAgentCliShellPath(options.hydratePath)
  }
}

/** Merges the login shell's PATH into this process once (cached), as CLI detection does. */
export async function hydrateAgentCliShellPath(
  hydratePath: () => Promise<HydrationResult> = hydrateShellPath
): Promise<void> {
  try {
    const result = await hydratePath()
    if (result.ok) {
      mergePathSegments(result.segments)
    }
  } catch (error) {
    // Detection failure must never permit config mutation.
    console.warn('[agent-hooks] Shell PATH hydration failed; using inherited PATH:', error)
  }
}

export async function detectLocalManagedAgentCliPresence(
  targets: readonly ManagedAgentHookTarget[],
  settings: CommandOverrideSettings,
  options: DetectOptions = {}
): Promise<LocalCliPresenceByAgent> {
  await maybeHydrateShellPath(options)
  const dirs = pathEntries(options.pathEnv ?? process.env.PATH ?? '')
  const homeDir = options.homeDir ?? homedir()
  const fileProbe = options.fileProbe ?? { isExecutableFile }
  const candidates = new Set<string>()
  for (const target of targets) {
    for (const candidate of target.executableCandidates) {
      if (!hasPathSeparatorToken(candidate)) {
        candidates.add(candidate)
      }
    }
    const override = overrideTokenForAgent(settings, target)
    if (override && !hasPathSeparatorToken(override)) {
      candidates.add(override)
    }
  }
  const found = new Map<string, string>()
  for (const candidate of candidates) {
    const executablePath = await probePathCandidate(candidate, dirs, fileProbe)
    if (executablePath) {
      found.set(candidate, executablePath)
    }
  }
  const result: LocalCliPresenceByAgent = {}
  for (const target of targets) {
    const override = overrideTokenForAgent(settings, target)
    if (override && hasPathSeparatorToken(override)) {
      const expanded = expandHomePathToken(override, homeDir)
      if (!path.isAbsolute(expanded)) {
        result[target.agent] = { state: 'unknown' }
        continue
      }
      result[target.agent] = (await fileProbe.isExecutableFile(expanded))
        ? { state: 'found', executablePath: expanded }
        : { state: 'missing' }
      continue
    }
    const targetCandidates = [...target.executableCandidates, ...(override ? [override] : [])]
    const executablePath = targetCandidates
      .map((candidate) => found.get(candidate))
      .find((candidate): candidate is string => candidate !== undefined)
    result[target.agent] = executablePath
      ? { state: 'found', executablePath }
      : { state: 'missing' }
  }
  return result
}
