/**
 * Agent/tool preflight detection. Split out of `ipc/preflight.ts` so the Quirky
 * runtime — which calls `detectInstalledAgentsWithShellPathHydration`
 * during normal operation — can reach this logic without
 * dragging `ipcMain` into its module graph. The Electron handler registration
 * stays in `ipc/preflight.ts` and imports from here.
 */
import { homedir } from 'node:os'
import path from 'node:path'
import type {
  PathSource,
  ShellHydrationFailureReason
} from '../../shared/shell-path-hydration-types'
import { hydrateShellPath, mergePathSegments } from '../startup/hydrate-shell-path'
import { _resetKnownHostsCache } from '../gitlab/gl-utils'
import type { PreflightRuntimeContext } from '../ipc/preflight-runtime-target'

export type { PreflightRuntimeContext }
import { hydrateShellPathForAgentDetection } from '../ipc/agent-detection-shell-path'
import {
  execLocalPreflightCommandOrThrow,
  findRunnableLocalCommand
} from '../ipc/preflight-command-exec'
import {
  detectRemoteWindowsTerminalCapabilities,
  type RemoteWindowsTerminalCapabilities
} from '../ipc/preflight-remote-windows-terminal-capabilities'
import {
  getTuiAgentDetectionProbeCommands,
  isDetectionUnsupportedInRuntime,
  KNOWN_TUI_AGENT_DETECTION_COMMANDS,
  resolveDetectedTuiAgentIds,
  type TuiAgentDetectionCommand
} from '../../shared/tui-agent-detection-commands'
import { normalizeDisabledTuiAgents } from '../../shared/tui-agent-selection'
import type { TuiAgent } from '../../shared/tui-agent'
import { extractExecutableToken } from '../../shared/managed-agent-command-token'
import { detectAgentCommandsOnHost } from './agent-command-detection'
export { detectAgentCommandsOnHost } from './agent-command-detection'

export type PreflightStatus = {
  git: { installed: boolean }
  gh: { installed: boolean; authenticated: boolean }
  // Why: optional so existing renderer call sites that only render git/gh
  // status keep typechecking. Consumers that surface GitLab-specific
  // affordances (the GitLab tab in the source picker, MR list, etc.)
  // gate on `glab?.authenticated`.
  glab?: { installed: boolean; authenticated: boolean }
}

export { detectRemoteWindowsTerminalCapabilities }
export type { RemoteWindowsTerminalCapabilities }

// Why: cache the result so repeated Landing mounts don't re-spawn processes.
// The check only runs once per app session — relaunch to re-check.
let cached: PreflightStatus | null = null
let cachedAtMs = 0
// bounds how often a missing gh/glab re-probes the login shell for a newly installed CLI
const UNAVAILABLE_CLI_RETRY_MS = 30_000
// Collapses concurrent callers (several panes mounting at once) onto one probe
// set instead of one full set each before the first result lands.
let preflightInFlight: Promise<PreflightStatus> | null = null

// Why a generation: two runs can overlap (a forced refresh started while a
// slower probe is still out). Without this the slower one settles last and
// writes its older result over the newer one, so the next caller reads staler
// status than the refresh it asked for. The epoch does the same for
// `_resetPreflightCache`, which integrations call on credential changes: a
// probe already in flight must not repopulate the cache it cleared.
let latestPreflightRun = 0
let preflightRunCounter = 0
let preflightCacheEpoch = 0

/** @internal - tests need a clean preflight cache between cases. */
export function _resetPreflightCache(): void {
  cached = null
  preflightInFlight = null
  latestPreflightRun = 0
  // Why bump rather than just clear: a probe already in flight would otherwise
  // settle after this and repopulate the cache an integration just invalidated.
  preflightCacheEpoch += 1
}

/** A CLI verdict and, on the local path, the exact copy that produced it. */
type CommandRuntime = { installed: boolean; binary?: string }

async function detectCommandRuntime(command: string): Promise<CommandRuntime> {
  // Pin auth to the copy that passed --version, so PATH cannot select the dead shim again.
  const probe = await findRunnableLocalCommand(command)
  return probe.status === 'available'
    ? { installed: true, binary: probe.binary }
    : { installed: false }
}

export type InstalledAgentDetectionOptions = {
  /** Agents disabled in Settings → Agents. Background callers skip probing them entirely. */
  disabledTuiAgents?: readonly TuiAgent[]
  /** Settings → Agents command overrides on this host; a resolvable override counts as installed. */
  agentCmdOverrides?: Partial<Record<TuiAgent, string>> | null
}

function activeDetectionCommands(
  options?: InstalledAgentDetectionOptions
): TuiAgentDetectionCommand[] {
  const disabled = new Set(normalizeDisabledTuiAgents(options?.disabledTuiAgents))
  if (disabled.size === 0) {
    return KNOWN_TUI_AGENT_DETECTION_COMMANDS
  }
  // A disabled agent is not a detection result even when another agent probes the same command.
  return KNOWN_TUI_AGENT_DETECTION_COMMANDS.filter((command) => !disabled.has(command.id))
}

/** Options carrying only configured overrides, so hosts without any keep the plain PATH probe. */
export function agentCommandOverrideDetectionOptions(
  overrides: InstalledAgentDetectionOptions['agentCmdOverrides']
): InstalledAgentDetectionOptions | undefined {
  return overrides && Object.values(overrides).some((command) => command?.trim())
    ? { agentCmdOverrides: overrides }
    : undefined
}

type OverrideProbe = { command: string; requiredCommands: string[] }

function overrideExecutableToken(override: string | undefined): string | null {
  const token = extractExecutableToken(override)
  // Probing only stats the path, so reject just what cannot name a file.
  return token && !/[\0\r\n]/.test(token) ? token : null
}

/** Each enabled agent's override executable, probed alongside the default commands. */
function overrideProbeCommands(
  commands: readonly TuiAgentDetectionCommand[],
  overrides: InstalledAgentDetectionOptions['agentCmdOverrides']
): Map<TuiAgent, OverrideProbe> {
  const probes = new Map<TuiAgent, OverrideProbe>()
  if (!overrides) {
    return probes
  }
  const supported = commands.filter(
    (command) => !isDetectionUnsupportedInRuntime(command, process.platform)
  )
  for (const id of new Set(supported.map((command) => command.id))) {
    const token = overrideExecutableToken(overrides[id])
    if (!token) {
      continue
    }
    // The terminal shell expands `~`; the probe stats the literal path.
    const command = token.startsWith('~/') ? path.join(homedir(), token.slice(2)) : token
    const own = supported.filter((entry) => entry.id === id)
    const ownCommands = new Set(own.map((entry) => entry.cmd))
    // The override replaces the agent's own binary, not a separate CLI it depends on.
    const requiredCommands = own
      .flatMap((entry) => entry.requiredCommands ?? [])
      .filter((required) => !ownCommands.has(required))
    probes.set(id, { command, requiredCommands })
  }
  return probes
}

export async function detectInstalledAgents(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<string[]> {
  const commands = activeDetectionCommands(options)
  // Why: a CLI outside PATH is reachable only through its override.
  const overrides = overrideProbeCommands(commands, options?.agentCmdOverrides)
  const probeCommands = [
    ...new Set([
      ...getTuiAgentDetectionProbeCommands(commands, process.platform),
      ...[...overrides.values()].map((probe) => probe.command)
    ])
  ]
  const found = await detectAgentCommandsOnHost(probeCommands, { context })
  const detected = resolveDetectedTuiAgentIds(commands, found, process.platform)
  for (const [id, probe] of overrides) {
    if (
      !detected.includes(id) &&
      found.has(probe.command) &&
      probe.requiredCommands.every((required) => found.has(required))
    ) {
      detected.push(id)
    }
  }
  return detected
}

export async function detectInstalledAgentsWithShellPathHydration(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<string[]> {
  await hydrateShellPathForAgentDetection(context)
  return detectInstalledAgents(context, options)
}

export type RefreshAgentsResult = {
  /** Agents detected after hydrating PATH from the user's login shell. */
  agents: string[]
  /** PATH segments that were added this refresh (empty if nothing new). */
  addedPathSegments: string[]
  /** True when the shell spawn succeeded. False = relied on existing PATH. */
  shellHydrationOk: boolean
  /** Whether `detectInstalledAgents` ran against shell-hydrated PATH or only
   *  the seed list from `patchPackagedProcessPath`. Drives the on_path:false
   *  triage in tile A on dashboard 1562016. */
  pathSource: PathSource
  /** Why hydration failed (or `'none'` on success). Typed against the shared
   *  alias so the IPC boundary stays in lockstep with the renderer-visible
   *  enum on `onboardingAgentPickedSchema`. */
  pathFailureReason: ShellHydrationFailureReason
}

/**
 * Re-spawn the user's login shell to refresh process.env.PATH, then re-run
 * agent detection. Called by the Agents settings pane when the user clicks
 * Refresh — handles the "installed a new CLI, Quirky doesn't see it yet" case
 * without requiring an app restart.
 */
export async function refreshShellPathAndDetectAgents(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<RefreshAgentsResult> {
  const hydration = await hydrateShellPath({ force: true })
  const added = hydration.ok ? mergePathSegments(hydration.segments) : []
  const agents = await detectInstalledAgents(context, options)
  return {
    agents,
    addedPathSegments: added,
    shellHydrationOk: hydration.ok,
    pathSource: hydration.ok ? 'shell_hydrate' : 'sync_seed_only',
    pathFailureReason: hydration.failureReason
  }
}

// Why the probe object rather than the bare command name: on the local path
// `binary` is the copy that just passed `--version`, which on a shim-shadowed
// host is not what PATH would resolve (#22975).
// gh's words for no usable login ("no oauth token found for <host>", "the token for <host> has
// expired"); a timeout or locked keyring is not one
const GH_NOT_LOGGED_IN = /no oauth token|not logged in|has expired/i

// a stored-token read takes ~0.1s; a short budget keeps a hung keyring inside the remote preflight call
const STORED_TOKEN_READ_TIMEOUT_MS = 2_000

function readErrorField(error: unknown, field: string): unknown {
  return typeof error === 'object' && error !== null
    ? Object.getOwnPropertyDescriptor(error, field)?.value
    : undefined
}

function isProbeTimeout(error: unknown): boolean {
  return (
    readErrorField(error, 'code') === 'ETIMEDOUT' ||
    readErrorField(error, 'killed') === true ||
    readErrorField(error, 'timedOut') === true
  )
}

// `auth status` checks online and can outlast the probe timeout on a slow network, so ask the CLI
// for its locally stored token instead; the token is never kept or logged. Undefined when undecidable.
async function hasStoredToken(
  binary: string,
  args: string[],
  extraEnv?: Record<string, string>
): Promise<boolean | undefined> {
  try {
    const { stdout } = await execLocalPreflightCommandOrThrow(binary, args, {
      terminationBarrier: true,
      timeoutMs: STORED_TOKEN_READ_TIMEOUT_MS,
      extraEnv
    })
    return stdout.trim() !== ''
  } catch (error) {
    const stderr = readErrorField(error, 'stderr')
    return !isProbeTimeout(error) && typeof stderr === 'string' && GH_NOT_LOGGED_IN.test(stderr)
      ? false
      : undefined
  }
}

export async function isGhAuthenticated(probe: CommandRuntime): Promise<boolean> {
  try {
    await execLocalPreflightCommandOrThrow(probe.binary ?? 'gh', ['auth', 'status'], {
      configuredProxy: true
    })
    // Why: for plain-text `gh auth status`, exit 0 means gh did not detect any
    // authentication issues for the checked hosts/accounts.
    return true
  } catch (error) {
    if (isProbeTimeout(error)) {
      // gh 2.17+; only an expiring token makes it call out, as auth status does
      const stored = await hasStoredToken(probe.binary ?? 'gh', ['auth', 'token'])
      return stored ?? cached?.gh.authenticated ?? false
    }
    // Why: some environments may surface partial command output on the thrown
    // error object. Keep a compatibility fallback so we avoid a false auth
    // warning if success markers are present despite a non-zero result.
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    return output.includes('Logged in') || output.includes('Active account: true')
  }
}

// Why: parallel to isGhAuthenticated for the glab CLI. glab writes auth
// status to stderr in some versions and stdout in others; check both.
export async function isGlabAuthenticated(probe: CommandRuntime): Promise<boolean> {
  try {
    await execLocalPreflightCommandOrThrow(probe.binary ?? 'glab', ['auth', 'status'], {
      configuredProxy: true
    })
    return true
  } catch (error) {
    if (isProbeTimeout(error)) {
      // reads env, keyring and config; the env stops glab's update check and telemetry calling out
      const stored = await hasStoredToken(
        probe.binary ?? 'glab',
        ['config', 'get', 'token', '--host', 'gitlab.com'],
        { GLAB_CHECK_UPDATE: 'false', GLAB_SEND_TELEMETRY: 'false' }
      )
      return stored ?? false
    }
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    return output.includes('Logged in')
  }
}

function hasUnavailableProviderCli(status: PreflightStatus): boolean {
  return !status.gh.installed || status.glab?.installed === false
}

export async function runPreflightCheck(
  force = false,
  context?: PreflightRuntimeContext
): Promise<PreflightStatus> {
  // a CLI installer may have added its directory to the login shell since the last probe
  const retryUnavailableCli =
    !force &&
    cached !== null &&
    hasUnavailableProviderCli(cached) &&
    Date.now() - cachedAtMs >= UNAVAILABLE_CLI_RETRY_MS
  if (!force && !retryUnavailableCli) {
    if (cached) {
      return cached
    }
    if (preflightInFlight) {
      return preflightInFlight
    }
  } else if (retryUnavailableCli && preflightInFlight) {
    return preflightInFlight
  }

  const runId = ++preflightRunCounter
  const epochAtStart = preflightCacheEpoch
  latestPreflightRun = runId

  const run = executePreflightCheck(force || (retryUnavailableCli && 'if-idle'), context)
  preflightInFlight = run
  try {
    const result = await run
    // Superseded by a newer run, or the cache was reset while this was out:
    // return what we probed, but do not let it become the cached answer.
    if (latestPreflightRun === runId && epochAtStart === preflightCacheEpoch) {
      cached = result
      cachedAtMs = Date.now()
    }
    return result
  } finally {
    // Why the identity check: a concurrent force run replaces this entry, and
    // that newer run must stay joinable after this one settles.
    if (preflightInFlight === run) {
      preflightInFlight = null
    }
  }
}

async function executePreflightCheck(
  force: boolean | 'if-idle',
  context: PreflightRuntimeContext | undefined
): Promise<PreflightStatus> {
  await hydrateShellPathForAgentDetection(context, force)

  if (force === true) {
    // Why: the GitLab known-hosts cache (gl-utils) is populated lazily on the
    // first GitLab request and never invalidated within a session. A user who
    // runs `glab auth login` for a self-hosted host after Quirky starts would
    // otherwise see "No GitLab project found" until app relaunch. The Re-check
    // path in IntegrationsPane forces preflight, so piggyback on that signal
    // to refresh the host list too.
    _resetKnownHostsCache()
  }

  const [gitProbe, ghProbe, glabProbe] = await Promise.all([
    detectCommandRuntime('git'),
    detectCommandRuntime('gh'),
    detectCommandRuntime('glab')
  ])

  const [ghAuthenticated, glabAuthenticated] = await Promise.all([
    ghProbe.installed ? isGhAuthenticated(ghProbe) : Promise.resolve(false),
    glabProbe.installed ? isGlabAuthenticated(glabProbe) : Promise.resolve(false)
  ])

  return {
    git: { installed: gitProbe.installed },
    gh: { installed: ghProbe.installed, authenticated: ghAuthenticated },
    glab: { installed: glabProbe.installed, authenticated: glabAuthenticated }
  }
}
