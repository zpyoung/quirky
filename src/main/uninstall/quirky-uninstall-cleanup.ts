import { access, readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-types'
import { isManagedAgentHookTarget } from '../../shared/managed-agent-hook-targets'
import type { CliInstallStatus } from '../../shared/cli-install-types'
import type { ServeServiceRun } from '../../shared/serve-service-unit-removal'
import type {
  QuirkyUninstallAgentEntry,
  QuirkyUninstallHostEntry,
  QuirkyUninstallPlan,
  QuirkyUninstallSimpleEntry,
  QuirkyUninstallStep
} from '../../shared/uninstall/quirky-uninstall-types'
import {
  getManagedAgentHookStatuses,
  removeManagedAgentHooks
} from '../agent-hooks/managed-agent-hook-controls'
import {
  findPluginHookFiles,
  removePluginHookFiles,
  type PluginHookRemoval
} from '../agent-hooks/opencode-pi-plugin-hook-files'
import type { QuirkyInstallIdentity } from './quirky-install-identity'
import { collapseHomePath, describeQuirkyUninstallPath } from './quirky-uninstall-path-display'
import { runBackgroundService, serviceEntry } from './quirky-uninstall-background-processes'
import { quirkyUninstallErrorText as errorText } from './quirky-uninstall-error-text'
import {
  stopUninstallTerminalDaemon,
  terminalDaemonUninstallEntry
} from './quirky-uninstall-terminal-daemon'

/** What the desktop app supplies to the cleanup. */
export type QuirkyUninstallHost = {
  homeDir: string
  userDataPath: string
  uid: number
  identity: QuirkyInstallIdentity
  /** Persists `agentStatusHooksEnabled: false`, so startup reconciliation cannot reinstall. */
  disableAgentStatusHooks: () => Promise<void>
  getCliStatus: () => Promise<CliInstallStatus | null>
  removeCli: () => Promise<CliInstallStatus>
  listHosts: () => Promise<QuirkyUninstallHostEntry[]>
  removeHostHooks: (hostId: string) => Promise<void>
  runServiceManager?: ServeServiceRun
}

const PLUGIN_AGENTS: ReadonlySet<string> = new Set(['opencode', 'pi', 'omp', 'prime-agent'])

function isQuirkyOwnedCli(status: CliInstallStatus | null): status is CliInstallStatus {
  return status !== null && (status.state === 'installed' || status.state === 'stale')
}

function hookScriptsDir(homeDir: string): string {
  return join(homeDir, '.quirky', 'agent-hooks')
}

/** Read-only: lists what Quirky added outside its own folders. */
export async function buildQuirkyUninstallPlan(
  host: QuirkyUninstallHost
): Promise<QuirkyUninstallPlan> {
  const registryAgents: QuirkyUninstallAgentEntry[] = getManagedAgentHookStatuses()
    .filter((status) => status.managedHooksPresent)
    .map((status) => ({
      agent: status.agent,
      paths: status.configPath ? [describeQuirkyUninstallPath(status.configPath, host)] : [],
      state: 'present',
      detail: null
    }))
  const pluginAgents: QuirkyUninstallAgentEntry[] = (
    await findPluginHookFiles({ homeDir: host.homeDir })
  ).map((entry) => ({
    ...entry,
    paths: entry.paths.map((path) => describeQuirkyUninstallPath(path, host)),
    state: 'present',
    detail: null
  }))
  const cli = await host.getCliStatus().catch(() => null)
  const scripts = hookScriptsDir(host.homeDir)
  const scriptsMissing = await access(scripts).catch(() => true)
  return {
    installKind: host.identity.installKind,
    agents: [...registryAgents, ...pluginAgents],
    cliCommand: isQuirkyOwnedCli(cli)
      ? {
          commandName: cli.commandName,
          location: cli.commandPath
            ? collapseHomePath(cli.commandPath, host.homeDir)
            : cli.commandName,
          state: 'present',
          detail: null
        }
      : null,
    backgroundService: await serviceEntry(host),
    hookScripts: !scriptsMissing
      ? { location: collapseHomePath(scripts, host.homeDir), state: 'present', detail: null }
      : null,
    hosts: await host.listHosts(),
    terminalDaemon: terminalDaemonUninstallEntry(),
    otherQuirkyBuildName: host.identity.otherQuirkyBuildName,
    appPath: host.identity.appPath
  }
}

function isPending(
  entry: { state: string },
  only: ReadonlySet<string> | null,
  id: string
): boolean {
  return entry.state !== 'removed' && (only === null || only.has(id))
}

function registryOutcome(
  status: AgentHookInstallStatus | undefined
): Pick<QuirkyUninstallAgentEntry, 'state' | 'detail'> {
  if (!status) {
    return { state: 'removed', detail: null }
  }
  if (status.state === 'error' || status.managedHooksPresent) {
    return { state: 'error', detail: status.detail ?? 'Quirky hooks are still in this file.' }
  }
  return { state: 'removed', detail: null }
}

async function runAgentHooks(
  plan: QuirkyUninstallPlan,
  host: QuirkyUninstallHost,
  only: ReadonlySet<string> | null
): Promise<QuirkyUninstallAgentEntry[]> {
  const pending = plan.agents.filter((entry) => isPending(entry, only, entry.agent))
  if (pending.length === 0) {
    return plan.agents
  }
  const update = (
    outcome: (
      entry: QuirkyUninstallAgentEntry
    ) => Pick<QuirkyUninstallAgentEntry, 'state' | 'detail'>
  ): QuirkyUninstallAgentEntry[] =>
    plan.agents.map((entry) => (pending.includes(entry) ? { ...entry, ...outcome(entry) } : entry))
  const otherBuild = plan.otherQuirkyBuildName
  if (otherBuild) {
    return update(() => ({ state: 'kept-shared', detail: `${otherBuild} still uses these hooks.` }))
  }
  try {
    await host.disableAgentStatusHooks()
  } catch (error) {
    const detail = `Could not turn off agent status hooks: ${errorText(error)}`
    return update(() => ({ state: 'error', detail }))
  }
  const pluginRemovals = new Map<string, PluginHookRemoval>(
    (
      await removePluginHookFiles({
        homeDir: host.homeDir,
        agents: pending.map((entry) => entry.agent)
      })
    ).map((removal) => [removal.agent, removal])
  )
  const registryAgents = pending.map((entry) => entry.agent).filter(isManagedAgentHookTarget)
  const statuses = new Map<string, AgentHookInstallStatus>(
    registryAgents.length === 0
      ? []
      : (await removeManagedAgentHooks({ agents: registryAgents })).map((status) => [
          status.agent,
          status
        ])
  )
  return update((entry) => {
    const plugin = pluginRemovals.get(entry.agent)
    if (plugin) {
      return plugin.error
        ? { state: 'error', detail: plugin.error }
        : { state: 'removed', detail: null }
    }
    return PLUGIN_AGENTS.has(entry.agent)
      ? { state: 'removed', detail: null }
      : registryOutcome(statuses.get(entry.agent))
  })
}

async function runCliCommand(
  plan: QuirkyUninstallPlan,
  host: QuirkyUninstallHost
): Promise<QuirkyUninstallPlan['cliCommand']> {
  const entry = plan.cliCommand
  if (!entry || entry.state === 'removed') {
    return entry
  }
  try {
    const status = await host.removeCli()
    return isQuirkyOwnedCli(status)
      ? { ...entry, state: 'error', detail: status.detail ?? 'The command is still registered.' }
      : { ...entry, state: 'removed', detail: null }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
}

async function runHookScripts(
  plan: QuirkyUninstallPlan,
  host: QuirkyUninstallHost
): Promise<QuirkyUninstallSimpleEntry | null> {
  const entry = plan.hookScripts
  if (!entry || entry.state === 'removed') {
    return entry
  }
  if (plan.otherQuirkyBuildName) {
    return {
      ...entry,
      state: 'kept-shared',
      detail: `${plan.otherQuirkyBuildName} still uses them.`
    }
  }
  // hook entries left in an agent's config still call these scripts on every event
  const stillHooked = plan.agents.filter(
    (agent) => agent.state !== 'removed' && !PLUGIN_AGENTS.has(agent.agent)
  )
  if (stillHooked.length > 0) {
    const names = stillHooked.map((agent) => agent.agent).join(', ')
    return { ...entry, state: 'kept-shared', detail: `Still used by ${names}.` }
  }
  try {
    await rm(hookScriptsDir(host.homeDir), { recursive: true, force: true })
    const quirkyDir = join(host.homeDir, '.quirky')
    if ((await readdir(quirkyDir).catch(() => ['?'])).length === 0) {
      await rmdir(quirkyDir)
    }
    return { ...entry, state: 'removed', detail: null }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
}

async function runSshHosts(
  plan: QuirkyUninstallPlan,
  host: QuirkyUninstallHost,
  only: ReadonlySet<string> | null
): Promise<QuirkyUninstallHostEntry[]> {
  const results: QuirkyUninstallHostEntry[] = []
  for (const entry of plan.hosts) {
    if (!isPending(entry, only, entry.hostId)) {
      results.push(entry)
      continue
    }
    // a Retry targets the host, so try it even if it was offline when the plan was built
    if (!entry.connected && only === null) {
      results.push({ ...entry, state: 'needs-user', detail: 'Not connected.' })
      continue
    }
    try {
      await host.removeHostHooks(entry.hostId)
      results.push({ ...entry, connected: true, state: 'removed', detail: null })
    } catch (error) {
      results.push({
        ...entry,
        state: entry.connected ? 'error' : 'needs-user',
        detail: errorText(error)
      })
    }
  }
  return results
}

/** Runs one step and returns the whole plan with that step's entries updated. */
export async function runQuirkyUninstallStep(
  plan: QuirkyUninstallPlan,
  step: QuirkyUninstallStep,
  host: QuirkyUninstallHost,
  only?: readonly string[]
): Promise<QuirkyUninstallPlan> {
  const filter = only && only.length > 0 ? new Set(only) : null
  switch (step) {
    case 'agent-hooks':
      return { ...plan, agents: await runAgentHooks(plan, host, filter) }
    case 'cli-command':
      return { ...plan, cliCommand: await runCliCommand(plan, host) }
    case 'background-service':
      return { ...plan, backgroundService: await runBackgroundService(plan, host) }
    case 'hook-scripts':
      return { ...plan, hookScripts: await runHookScripts(plan, host) }
    case 'ssh-hosts':
      return { ...plan, hosts: await runSshHosts(plan, host, filter) }
    case 'terminal-daemon':
      return {
        ...plan,
        terminalDaemon: await stopUninstallTerminalDaemon(plan.terminalDaemon, host.userDataPath)
      }
  }
}
