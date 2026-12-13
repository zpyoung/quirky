// The runtime Quirky installs for an agent, on the host that receives the call: the one that runs
// that agent's chats. Needs no workspace. Negotiated by `managed-runtime.install.v1`; Remove by
// `managed-runtime.remove.v1`. Status is pushed: a snapshot on subscribe, then one per state
// revision.

import type { QuirkyRuntimeService } from '../../quirky-runtime'
import {
  ManagedRuntimeAgentParams,
  ManagedRuntimeCancelParams
} from '../../../../shared/rpc-contract/managed-runtime-install-params'
import {
  ACP_LAUNCH_SPECS,
  acpLaunchSpecFor,
  acpLaunchSpecForProgram
} from '../../../acp/acp-launch-specs'
import {
  probeAcpLaunchVersion,
  resolveAcpLaunchCommand
} from '../../../acp/acp-structured-launch-resolution'
import { isAbsolute } from 'node:path'
import {
  ManagedRuntimeInstallation,
  type ManagedRuntimeInstallationDeps
} from '../../../node-runtime/managed-runtime-installation'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/structured-agent-session-adapter'
import { getProfileUserDataPath } from '../../../quirky-profiles/profile-storage-paths'
import { stopStructuredAgentChats } from '../../structured-agent-chat-stop'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../structured-agent-launch-support'
import { isPathInsideOrEqual } from '../../../../shared/cross-platform-path'
import { resolveCliCommand } from '../../../../shared/node-cli-command-resolution'
import { hasExplicitTuiLaunchCommand } from '../../../../shared/tui-agent-launch-command-override'
import {
  isManagedAgentCli,
  MANAGED_AGENT_CLI_IDS,
  managedAgentCli,
  onManagedAgentUse,
  rememberManagedAgentRelease,
  type ManagedAgentCliId
} from '../../../managed-agent-cli/managed-agent-cli-registry'
import { defineMethod, defineStreamingMethod } from '../core'
import { MERCURY_RUNTIME_AGENT } from '../../../../shared/mercury-runtime'
import {
  createMercuryManagedRuntime,
  currentMercuryHost,
  getMercuryRuntimeManager,
  mercuryUnavailableNote
} from '../../../mercury/mercury-managed-runtime'
import { MERCURY_QUALIFIED_RELEASE } from '../../../mercury/mercury-qualified-release'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'

const installations = new Map<string, ManagedRuntimeInstallation>()

function installationFor(agent: string, runtime: QuirkyRuntimeService): ManagedRuntimeInstallation {
  const existing = installations.get(agent)
  if (existing) {
    return existing
  }
  const installation =
    agent === MERCURY_RUNTIME_AGENT
      ? mercuryInstallation()
      : isManagedAgentCli(agent)
        ? agentCliInstallation(agent, runtime)
        : acpInstallation(agent, runtime)
  installations.set(agent, installation)
  return installation
}

function acpInstallation(agent: string, runtime: QuirkyRuntimeService): ManagedRuntimeInstallation {
  const spec = acpLaunchSpecFor(agent)
  if (!spec?.managedRuntime) {
    throw new Error(`Quirky installs no runtime for ${agent}.`)
  }
  const dataDirectory = getProfileUserDataPath()
  const releases = spec.managedRuntime.root(dataDirectory)
  // What a start would run, outside Quirky's releases: the launch's own lookup decides.
  const findExternal: ManagedRuntimeInstallationDeps['findExternal'] = async () => {
    const settings = runtime.requireStore().getSettings()
    const env = {
      ...(await resolveHostStructuredAgentLaunchEnvironment(agent, settings)),
      ...spec.env
    }
    try {
      const command = resolveAcpLaunchCommand(spec, env, {
        commandSettings: settings,
        dataDirectory
      })
      if (command === spec.command || isPathInsideOrEqual(releases, command)) {
        return null
      }
      const program = acpLaunchSpecForProgram(spec, command)
      const { supported } = await probeAcpLaunchVersion(
        program,
        { command, cwd: dataDirectory, env },
        false
      )
      if (!supported) {
        return null
      }
      const preferred =
        (program !== spec && spec.alternateProgram?.prefer === true) ||
        (!spec.ignoreAgentCommandSetting && hasExplicitTuiLaunchCommand(settings, spec.agent))
      return preferred ? 'preferred' : 'fallback'
    } catch (error) {
      // An unrunnable Command setting refuses the start itself; it is no copy.
      if (isAgentSessionPreSpawnError(error)) {
        return null
      }
      throw error
    }
  }
  const { launchGate } = spec
  const managedRuntime = spec.managedRuntime
  // Chats, starts, copies, sign-ins and children not proven gone all hold the gate's fence.
  const fence = (work: () => Promise<void>): Promise<void> =>
    launchGate
      ? launchGate.run(() => stopStructuredAgentChats(agent, managedRuntime.label), work)
      : Promise.reject(new Error(`${managedRuntime.label} cannot be removed on this host.`))
  // The chat host's own state root, where its launches look.
  return new ManagedRuntimeInstallation(agent, managedRuntime, {
    dataDirectory,
    findExternal,
    fence
  })
}

/** Mercury never runs a copy found outside Quirky's releases, and starts only when acquired. */
function mercuryInstallation(): ManagedRuntimeInstallation {
  const dataDirectory = getProfileUserDataPath()
  const release = MERCURY_QUALIFIED_RELEASE
  const host = currentMercuryHost()
  const manager = getMercuryRuntimeManager(dataDirectory)
  let shownFolder: string | null | undefined
  const installation: ManagedRuntimeInstallation = new ManagedRuntimeInstallation(
    MERCURY_RUNTIME_AGENT,
    createMercuryManagedRuntime(release, host),
    {
      dataDirectory,
      findExternal: async () => null,
      onRelease: (folder) => {
        if (shownFolder !== undefined && folder !== shownFolder) {
          void manager.activateInstalledRelease().catch((error: unknown) => {
            console.warn('[mercury] owners not moved to the installed release:', error)
          })
        }
        shownFolder = folder
      },
      onSettled: (operation) => {
        if (operation.kind === 'install' && operation.phase === 'succeeded') {
          manager.clearFaults()
        }
      },
      readNotes: () => {
        const { fault } = manager.describe()
        return { ...mercuryUnavailableNote(release, host), ...(fault ? { fault } : {}) }
      },
      fence: (work) => manager.withOwnersStopped('removed', work)
    }
  )
  manager.subscribe(() => installation.noteChanged())
  return installation
}

/** These chats run the user's own install when the host has one, so Quirky's copy is the fallback. */
function agentCliInstallation(
  agent: ManagedAgentCliId,
  runtime: QuirkyRuntimeService
): ManagedRuntimeInstallation {
  const managedRuntime = managedAgentCli(agent).runtime
  const findExternal: ManagedRuntimeInstallationDeps['findExternal'] = async () => {
    const settings = runtime.requireStore().getSettings()
    if (hasExplicitTuiLaunchCommand(settings, agent)) {
      return 'preferred'
    }
    const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
    const homePath = env.HOME ?? env.USERPROFILE
    const resolved = resolveCliCommand(agent, {
      pathEnv: env.PATH ?? env.Path ?? null,
      ...(homePath ? { homePath } : {})
    })
    return isAbsolute(resolved) ? 'preferred' : null
  }
  return new ManagedRuntimeInstallation(agent, managedRuntime, {
    dataDirectory: getProfileUserDataPath(),
    findExternal,
    onRelease: (folder) => rememberManagedAgentRelease(agent, folder),
    // No launch gate tracks these processes; stopping the agent's chats first is the closest fence.
    fence: (work) => stopStructuredAgentChats(agent, managedRuntime.label).then(work)
  })
}

/** Each installation reclaims stale releases and reports its release when created, so create them
 *  every launch, not only when a client asks. */
export function reclaimManagedRuntimeReleasesAtLaunch(runtime: QuirkyRuntimeService): void {
  const agents = [
    MERCURY_RUNTIME_AGENT,
    ...ACP_LAUNCH_SPECS.filter((spec) => spec.managedRuntime).map((spec) => spec.agent),
    ...MANAGED_AGENT_CLI_IDS
  ]
  for (const agent of agents) {
    try {
      installationFor(agent, runtime)
    } catch (error) {
      console.warn(`[managed-runtime] ${agent} releases not reclaimed at launch:`, error)
    }
  }
}

const AUTO_UPDATE_FIRST_CHECK_MS = 2 * 60_000
const AUTO_UPDATE_USE_THROTTLE_MS = 10 * 60_000
let autoUpdatesStarted = false
const lastUseCheck = new Map<string, number>()

function checkForUpdate(agent: string): void {
  installations
    .get(agent)
    ?.updateIfBehind()
    .catch((error: unknown) => {
      console.warn(`[managed-runtime] ${agent} update check failed:`, error)
    })
}

/** Keeps Quirky's own copies current without a client ever prompting: once after launch, then as
 *  they're used. */
export function startManagedRuntimeAutoUpdates(): void {
  if (autoUpdatesStarted) {
    return
  }
  autoUpdatesStarted = true
  // Wait out startup so the first check never competes with launching the app.
  setTimeout(() => {
    for (const agent of installations.keys()) {
      checkForUpdate(agent)
    }
  }, AUTO_UPDATE_FIRST_CHECK_MS).unref()
  // Use is the signal a copy matters; the release lookup itself is cached for an hour.
  onManagedAgentUse((agent) => {
    const now = Date.now()
    if (now - (lastUseCheck.get(agent) ?? 0) >= AUTO_UPDATE_USE_THROTTLE_MS) {
      lastUseCheck.set(agent, now)
      checkForUpdate(agent)
    }
  })
}

export const MANAGED_RUNTIME_INSTALL_METHODS = [
  defineStreamingMethod({
    name: 'managedRuntime.subscribe',
    permission: 'workspace',
    params: ManagedRuntimeAgentParams,
    handler: async ({ agent }, ctx, emit) => {
      const installation = installationFor(agent, ctx.runtime)
      // A failed first read fails the subscribe; a later one keeps the client's last snapshot.
      let shown = await installation.status()
      const frame = ctx.requestId ? `:${ctx.requestId}` : ''
      const subscriptionId = `managedRuntime:${ctx.connectionId ?? 'local'}:${agent}${frame}`
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      let reading = false
      let again = false
      // One read at a time; revisions during it coalesce into one more read.
      const follow = async (): Promise<void> => {
        again = true
        if (reading) {
          return
        }
        reading = true
        try {
          while (again && !stream.isClosed()) {
            again = false
            const next = await installation.status(false)
            if (next.revision !== shown.revision && !stream.isClosed()) {
              shown = next
              emit(next)
            }
          }
        } catch (error) {
          console.warn(`[managed-runtime] ${agent} status not read for a subscriber:`, error)
        } finally {
          reading = false
        }
      }
      dispose = installation.subscribe(() => void follow())
      emit(shown)
      // Catches a revision between the first read and the subscribe.
      void follow()
    }
  }),
  defineMethod({
    name: 'managedRuntime.install',
    permission: 'host-admin',
    params: ManagedRuntimeAgentParams,
    handler: async ({ agent }, { runtime }) => {
      const installation = installationFor(agent, runtime)
      installation.install()
      return installation.status()
    }
  }),
  defineMethod({
    name: 'managedRuntime.cancel',
    permission: 'host-admin',
    params: ManagedRuntimeCancelParams,
    handler: async ({ agent, operationId }, { runtime }) => {
      // The outcome once the run has unwound: `cancelled`, or `succeeded` if it had committed.
      return await installationFor(agent, runtime).cancel(operationId)
    }
  }),
  defineMethod({
    name: 'managedRuntime.remove',
    permission: 'host-admin',
    params: ManagedRuntimeAgentParams,
    handler: async ({ agent }, { runtime }) => {
      const installation = installationFor(agent, runtime)
      installation.remove()
      return installation.status()
    }
  })
] as const
