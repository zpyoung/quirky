import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import {
  AGENT_CLI_UPDATE_AGENTS,
  AGENT_CLI_UPDATE_MAX_MS,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult,
  type AgentCliUpdateRunResult
} from '../../shared/agent-cli-update'
import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'
import { compareAppVersions } from '../../shared/app-version'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { resolveCliCommand } from '../../shared/node-cli-command-resolution'
import { PrioritySemaphore } from '../../shared/priority-semaphore'
import { TUI_AGENT_CONFIG } from '../../shared/tui-agent-config'
import { hasExplicitTuiLaunchCommand } from '../../shared/tui-agent-launch-command-override'
import { isTuiAgentEnabled } from '../../shared/tui-agent-selection'
import { acpLaunchSpecFor } from '../acp/acp-launch-specs'
import { readAgentCliVersion } from '../agent-cli-version-probe'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import { resolveHostStructuredAgentLaunchEnvironment } from '../runtime/structured-agent-launch-support'
import { latestAgentCliRelease } from './agent-cli-latest-release'
import {
  AGENT_CLI_UPDATE_DEFINITIONS,
  type AgentCliUpdatePlan,
  homebrewCliUpdate
} from './agent-cli-update-plans'

type Settings = Parameters<typeof resolveHostStructuredAgentLaunchEnvironment>[1] &
  Partial<Pick<GlobalSettings, 'disabledTuiAgents'>>

type PersonalCli = { program: string; realPath: string; env: Record<string, string>; cwd: string }
type ReleaseState = { cli: PersonalCli; installed: string; latest: string | null }
type VersionRead = { stamp: string; version: string | null; expiresAt: number }

const VERSION_PROBE_CACHE_MS = 5 * 60_000
const probes = new PrioritySemaphore(3)
const versions = new Map<AgentCliUpdateAgent, VersionRead>()
const checks = new Map<AgentCliUpdateAgent, Promise<AgentCliUpdate | null>>()
const completedRuns = new Map<AgentCliUpdateAgent, number>()
let activeRun: { agent: AgentCliUpdateAgent; result: Promise<AgentCliUpdateRunResult> } | null =
  null

async function resolvePersonalCli(
  agent: AgentCliUpdateAgent,
  settings: Settings
): Promise<PersonalCli | null> {
  const spec = acpLaunchSpecFor(agent)
  if (
    !isTuiAgentEnabled(agent, settings.disabledTuiAgents) ||
    (!spec?.ignoreAgentCommandSetting && hasExplicitTuiLaunchCommand(settings, agent))
  ) {
    return null
  }
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  const homePath = env.HOME || homedir()
  const pathEnv = [env.PATH, ...(spec?.installDirectories({ env, homePath }) ?? [])]
    .filter(Boolean)
    .join(':')
  const command =
    AGENT_CLI_UPDATE_DEFINITIONS[agent].command ??
    spec?.command ??
    TUI_AGENT_CONFIG[agent].detectCmd
  const program = resolveCliCommand(command, { pathEnv, homePath })
  const managedRoot = join(getProfileUserDataPath(), 'agent-runtimes')
  if (!isAbsolute(program) || isPathInsideOrEqual(managedRoot, program)) {
    return null
  }
  const [found, canonicalManagedRoot] = await Promise.all([
    realpath(program).catch(() => null),
    realpath(managedRoot).catch(() => managedRoot)
  ])
  if (!found || isPathInsideOrEqual(canonicalManagedRoot, found)) {
    return null
  }
  // Start outside workspaces so their local config cannot turn a host update into a project command.
  return { program, realPath: found, env, cwd: homePath }
}

async function installedVersion(
  agent: AgentCliUpdateAgent,
  cli: PersonalCli,
  fresh: boolean
): Promise<string | null> {
  const metadata = await stat(cli.realPath)
  const stamp = `${cli.program}:${cli.realPath}:${metadata.ino}:${metadata.mtimeMs}:${metadata.size}`
  const cached = versions.get(agent)
  if (!fresh && cached?.stamp === stamp && Date.now() < cached.expiresAt) {
    return cached.version
  }
  const { version } = await readAgentCliVersion(
    cli,
    AGENT_CLI_UPDATE_DEFINITIONS[agent].parseVersion
  )
  // Share probes across callers; an actual file replacement still invalidates the stamp.
  versions.set(agent, { stamp, version, expiresAt: Date.now() + VERSION_PROBE_CACHE_MS })
  return version
}

export type AgentCliLaunchSettings = Settings

/**
 * The release of the executable a default-command launch of `agent` runs on this host, or null
 * when the agent has a custom command, is disabled, resolves to a Quirky-managed copy, or its
 * version cannot be read. The read is keyed to that file, so a replaced executable is read again.
 */
export async function readLaunchableAgentCliVersion(
  agent: AgentCliUpdateAgent,
  settings: Settings
): Promise<string | null> {
  const cli = await resolvePersonalCli(agent, settings)
  if (!cli) {
    return null
  }
  const release = await probes.acquire(0)
  try {
    return await installedVersion(agent, cli, false)
  } finally {
    release()
  }
}

async function readReleaseState(
  agent: AgentCliUpdateAgent,
  settings: Settings,
  fresh: boolean
): Promise<ReleaseState | null> {
  const cli = await resolvePersonalCli(agent, settings)
  if (!cli) {
    return null
  }
  const release = await probes.acquire(fresh ? 0 : 1)
  let installed: string | null
  try {
    installed = await installedVersion(agent, cli, fresh)
  } finally {
    release()
  }
  if (!installed) {
    return null
  }
  const definition = AGENT_CLI_UPDATE_DEFINITIONS[agent].release
  const latest = await latestAgentCliRelease(
    typeof definition === 'function' ? definition(installed) : definition,
    cli.realPath,
    cli.env
  )
  return { cli, installed, latest }
}

function updatePlan(agent: AgentCliUpdateAgent, state: ReleaseState): AgentCliUpdatePlan {
  const brew = homebrewCliUpdate(state.cli.realPath)
  if (brew) {
    return { kind: 'command', command: `brew upgrade ${brew.cask ? '--cask ' : ''}${brew.keg}` }
  }
  const plan = AGENT_CLI_UPDATE_DEFINITIONS[agent].plan
  return typeof plan === 'function' ? plan(state.installed) : plan
}

async function readUpdate(
  agent: AgentCliUpdateAgent,
  settings: Settings
): Promise<AgentCliUpdate | null> {
  const state = await readReleaseState(agent, settings, false)
  if (!state?.latest || compareAppVersions(state.installed, state.latest) >= 0) {
    return null
  }
  const plan = updatePlan(agent, state)
  return {
    agent,
    installedVersion: state.installed,
    latestVersion: state.latest,
    action: plan.kind === 'update' ? { kind: 'update' } : plan
  }
}

function sharedCheck(
  agent: AgentCliUpdateAgent,
  settings: Settings
): Promise<AgentCliUpdate | null> {
  let check = checks.get(agent)
  if (!check) {
    check = readUpdate(agent, settings)
      .catch(() => null)
      .finally(() => checks.delete(agent))
    checks.set(agent, check)
  }
  return check
}

export async function checkAgentCliUpdates(settings: Settings): Promise<AgentCliUpdateCheckResult> {
  const startingRuns = new Map(completedRuns)
  const updating = activeRun?.agent
  const reads = await Promise.all(
    AGENT_CLI_UPDATE_AGENTS.map((agent) =>
      agent === updating ? null : sharedCheck(agent, settings)
    )
  )
  for (const [agent, revision] of completedRuns) {
    if (revision !== startingRuns.get(agent) && activeRun?.agent !== agent) {
      reads[AGENT_CLI_UPDATE_AGENTS.indexOf(agent)] = await sharedCheck(agent, settings)
    }
  }
  return {
    updates: reads.filter(
      (row): row is AgentCliUpdate => row !== null && row.agent !== activeRun?.agent
    ),
    updating: activeRun?.agent ?? null
  }
}

async function updateAgentCli(
  agent: AgentCliUpdateAgent,
  settings: Settings
): Promise<AgentCliUpdateRunResult> {
  await checks.get(agent)
  const before = await readReleaseState(agent, settings, true)
  if (!before) {
    return { ok: false, reason: 'not_available' }
  }
  if (before.latest && compareAppVersions(before.installed, before.latest) >= 0) {
    return { ok: true }
  }
  const plan = updatePlan(agent, before)
  if (plan.kind !== 'update') {
    return { ok: false, reason: 'not_available' }
  }
  const { program, env, cwd } = before.cli
  const result = await runProcess(
    {
      program,
      args: plan.args,
      env,
      cwd,
      timeoutMs: AGENT_CLI_UPDATE_MAX_MS,
      terminationBarrier: true,
      maxOutputBytes: 16 * 1024
    },
    'tail'
  )
  versions.delete(agent)
  agentModelCatalogStore.expireAgent(agent)
  // The updater may replace a different PATH entry, or return a failure after it installed.
  const after = await readReleaseState(agent, settings, true)
  const cleanExit = result.code === 0 && !result.timedOut
  if (after?.latest && compareAppVersions(after.installed, after.latest) >= 0) {
    return { ok: true }
  }
  if (
    after &&
    !after.latest &&
    cleanExit &&
    compareAppVersions(after.installed, before.installed) !== 0
  ) {
    return { ok: true, verification: 'version_changed' }
  }
  const output = stripAnsiEscapeSequences(`${result.stdout}\n${result.stderr}`).trim()
  const version = after
    ? `${after.cli.program}: ${after.installed}${after.latest ? ` (latest: ${after.latest})` : ''}`
    : null
  return {
    ok: false,
    reason: result.timedOut ? 'timed_out' : cleanExit && !after?.latest ? 'unverified' : 'failed',
    output: [output, version].filter(Boolean).join('\n\n')
  }
}

export function runAgentCliUpdate(
  agent: AgentCliUpdateAgent,
  settings: Settings
): Promise<AgentCliUpdateRunResult> {
  if (activeRun) {
    return activeRun.agent === agent
      ? activeRun.result
      : Promise.resolve({ ok: false, reason: 'busy' })
  }
  const result = updateAgentCli(agent, settings)
    .catch((error: unknown): AgentCliUpdateRunResult => ({
      ok: false,
      reason: 'failed',
      output: error instanceof Error ? error.message : String(error)
    }))
    .finally(() => {
      completedRuns.set(agent, (completedRuns.get(agent) ?? 0) + 1)
      activeRun = null
    })
  activeRun = { agent, result }
  return result
}
