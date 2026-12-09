// Quirky's own copies of agent CLIs, for hosts without the user's own; the user's install always wins.

import { existsSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import type { ManagedRuntime } from '../node-runtime/managed-runtime-release'
import {
  CLAUDE_MANAGED_RUNTIME,
  claudeManagedExecutable,
  claudeManagedPlatform
} from '../claude/claude-managed-runtime'
import {
  CODEX_MANAGED_RUNTIME,
  codexManagedExecutable,
  codexManagedTarget
} from '../codex/codex-managed-runtime'
import { readInheritedPath } from '../ipc/pty/host-env/path'

export const MANAGED_AGENT_CLI_IDS = ['claude', 'codex'] as const
export type ManagedAgentCliId = (typeof MANAGED_AGENT_CLI_IDS)[number]

type ManagedAgentCli = {
  runtime: ManagedRuntime
  /** Whether this host has a build to download. */
  available: () => boolean
  executable: (folder: string) => string
}

const MANAGED_AGENT_CLIS: Record<ManagedAgentCliId, ManagedAgentCli> = {
  claude: {
    runtime: CLAUDE_MANAGED_RUNTIME,
    available: () => claudeManagedPlatform() !== null,
    executable: claudeManagedExecutable
  },
  codex: {
    runtime: CODEX_MANAGED_RUNTIME,
    available: () => codexManagedTarget() !== null,
    executable: codexManagedExecutable
  }
}

export function isManagedAgentCli(agent: string): agent is ManagedAgentCliId {
  return Object.hasOwn(MANAGED_AGENT_CLIS, agent)
}

export function managedAgentCli(agent: ManagedAgentCliId): ManagedAgentCli {
  return MANAGED_AGENT_CLIS[agent]
}

const installedFolders = new Map<ManagedAgentCliId, string>()

/** The installation reports each release it reads from disk, so lookups here never touch the disk. */
export function rememberManagedAgentRelease(agent: ManagedAgentCliId, folder: string | null): void {
  if (folder) {
    installedFolders.set(agent, folder)
  } else {
    installedFolders.delete(agent)
  }
}

let managedUseListener: ((agent: ManagedAgentCliId) => void) | null = null

/** Told each time a launch resolves to Quirky's copy, so updates follow real use instead of a timer. */
export function onManagedAgentUse(listener: (agent: ManagedAgentCliId) => void): void {
  managedUseListener = listener
}

/** Quirky's installed copy of `agent` on this host, used only when the user has none of their own. */
export function managedAgentCommand(agent: ManagedAgentCliId): string | null {
  const folder = installedFolders.get(agent)
  if (!folder) {
    return null
  }
  managedUseListener?.(agent)
  return MANAGED_AGENT_CLIS[agent].executable(folder)
}

const MANAGED_CLAUDE_ENV = { DISABLE_AUTOUPDATER: '1' } as const

/** What Quirky's own Claude needs so it never updates itself or rewrites the user's Claude settings. */
export function managedClaudeLaunchEnv(command: string): Record<string, string> {
  const folder = installedFolders.get('claude')
  return folder && command === MANAGED_AGENT_CLIS.claude.executable(folder)
    ? { ...MANAGED_CLAUDE_ENV }
    : {}
}

/** The user's own install wins; Quirky's copy serves hosts that have none. */
export function orUseManagedAgentCopy(agent: ManagedAgentCliId, resolved: string): string {
  return isAbsolute(resolved) ? resolved : (managedAgentCommand(agent) ?? resolved)
}

/** Last on PATH, so sign-in commands and CLI tabs reach Quirky's copies and never shadow the user's own. */
export function appendManagedAgentDirsToChildPath(env: Record<string, string>): void {
  delete env.QUIRKY_MANAGED_AGENT_PATH
  // Opening a terminal isn't use of an agent, so this reads the folders without the use hook.
  const folders = MANAGED_AGENT_CLI_IDS.flatMap((agent) => {
    const folder = installedFolders.get(agent)
    return folder ? [dirname(MANAGED_AGENT_CLIS[agent].executable(folder))] : []
  })
  if (folders.length === 0) {
    return
  }
  const entries = readInheritedPath(env).split(delimiter).filter(Boolean)
  const claudeFolder = installedFolders.get('claude')
  if (
    claudeFolder &&
    !entries.some((entry) => existsSync(join(entry, 'claude'))) &&
    !(env.DISABLE_AUTOUPDATER ?? '').length
  ) {
    Object.assign(env, MANAGED_CLAUDE_ENV)
  }
  const missing = folders.filter((folder) => !entries.includes(folder))
  if (missing.length > 0) {
    env.PATH = [...entries, ...missing].join(delimiter)
  }
  // Startup files re-add them after a login profile rebuilds PATH.
  env.QUIRKY_MANAGED_AGENT_PATH = folders.join(delimiter)
}
