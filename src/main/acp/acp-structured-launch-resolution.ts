// How a durable session record becomes an ACP agent launch, on the machine this runtime runs on.
//
// Every input is read back from the record the store made durable, never from the call that
// triggered the acquire: the working directory, the account home, and the provider session a
// resume names are the ones this session proved.

import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { homedir } from 'node:os'
import { parseAgentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import {
  agentSessionProviderHandleChainHead,
  agentSessionProviderHandleKey,
  type AgentSessionProviderHandleChain
} from '../../shared/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../shared/agent-session-account-home'
import type { resolveCliCommand } from '../../shared/node-cli-command-resolution'
import { agentSessionRefusalError } from '../../shared/agent-session-wire-refusals'
import {
  resolveAgainAfterRefreshOnMissingProgram,
  resolveStructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../native-chat/structured-agent-command-resolution'
import { probeAgentCliVersion } from '../agent-cli-version-probe'
import {
  copyBesidePinnedMembers,
  resolveInstalledRuntimeRelease
} from '../node-runtime/managed-runtime-release'
import { hasExplicitTuiLaunchCommand } from '../../shared/tui-agent-launch-command-override'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import type { JournalLoad } from '../native-chat/agent-session-journal/journal-open'
import {
  isProviderTimelineTurnInNamespace,
  providerTimelineKeyPart,
  spelledProviderTimelineItemKey
} from '../native-chat/agent-session-timeline/provider-timeline-identity'
import { nativeChatSkillEngineFor } from '../../shared/native-chat-shared-skills'
import { staticSharedSkillChannel } from '../native-chat/shared-skills/shared-skill-engine-view'
import { quirkySkillDelivery } from '../native-chat/shared-skills/shared-skill-quirky-delivery'
import type { DeclaredProgramStart } from '../runtime/structured-agent-declared-launch-check'
import type { StructuredAgentLaunchPartResolver } from '../runtime/structured-agent-launch-composition'
import { STRUCTURED_CHILD_ENV_TO_DELETE } from '../runtime/structured-session-child-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  withNativeChatVisualsEnv
} from '../native-chat/native-chat-visuals-delivery'
import { pinDeclaredAcpProgramStart } from './acp-declared-program-start'
import { acpLaunchSpecForProgram, type AcpLaunchSpec } from './acp-launch-specs'
import { acpSessionNotRestoredItem } from './acp-session-reopen-failure'
import { loadAcpVisualsSkill, type AcpLaunchVisualsDeps } from './acp-structured-launch-visuals'
import {
  consultPeerLaunchBasis,
  isConsultPeerRecord
} from '../native-chat/consult-peer-session-gate'

export type AcpStructuredLaunch = {
  spec: AcpLaunchSpec
  command: string
  args: string[]
  /** A plugin program's gate, which every spawn of `command` goes through. */
  start?: DeclaredProgramStart
  cwd: string
  /** The child's sealed environment; a read that starts no child gets the agent's own. */
  env: Record<string, string>
  /** Keys the child must not inherit from this process's own environment. */
  envToDelete: string[]
  intendedOptions?: Readonly<Record<string, string>>
  fullAccess: boolean
  version?: string
  /** No host MCP servers are delivered to read-only consult peers. */
  mcpWorkspaceId?: string
  /** The provider session to load; null starts a new one. */
  resume: {
    cursor?: string
    sessionId: string
    /** The chain key of the session to load, which a fresh session names if it takes over. */
    key: string
    /** An adopted transcript must open the conversation it imported, not a new one. */
    requireRestore?: true
    /** Only a session this chat created and never exchanged a turn on may be one the agent never
     *  saved, and so be superseded. Read only when the agent cannot reopen it. */
    mayBeUnsaved: () => boolean
    /** Keys of the conversations the chain says the agent lost whose warning row the chat does not
     *  hold, as when the attach that would have written it failed. Read once the start succeeds. */
    unannouncedLosses: () => string[]
  } | null
}

export type AcpStructuredLaunchPartDeps = {
  /** The chat's journal as it stands, read without opening it; null when it has none. */
  readJournal: (sessionId: string) => JournalLoad | null
  resolveCommand?: typeof resolveCliCommand
  homePath?: string
  /** The environment the child process inherits at spawn; this process's own by default. */
  inheritedEnv?: NodeJS.ProcessEnv
  probeVersion?: typeof probeAgentCliVersion
  /** Quirky's data folder on this host, which holds the spec's managed runtime. */
  dataDirectory: string
} & Pick<AcpLaunchVisualsDeps, 'logger'>

/** What a launch's binary and environment are read from; a catalog probe reads the same. */
export type AcpLaunchInvocationDeps = {
  /** The shared base env; re-read per acquisition. */
  resolveEnvironment: () => Promise<Record<string, string>>
  /** The user's per-agent environment overlay from settings. */
  resolveLaunchEnv?: (agent: string) => Record<string, string>
  /** The user's per-agent Command setting, re-read per acquisition; none runs the stock binary. */
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  /** Rereads that env when the agent's program is not found in it; absent never retries. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Where the program starts, for a PATH entry relative to it; Quirky's own when absent. */
  resolveWorkingDirectory?: () => Promise<string> | string
  preferManaged?: boolean
} & Pick<
  AcpStructuredLaunchPartDeps,
  'resolveCommand' | 'homePath' | 'inheritedEnv' | 'dataDirectory'
>

/** The binary a launch with `env` spawns: the applicable Command setting when set, else the stock
 *  binary from PATH, then the agent's own install directories. A spec with a managed runtime runs
 *  its installed release before those, and a copy from them only beside every pinned member, then
 *  its alternate program from the same search; the bare name when none qualifies. A create's version check resolves through here too, so it asks
 *  about the same file. A null `dataDirectory` skips the installed release. */
export function resolveAcpLaunchCommand(
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  options: {
    commandSettings?: StructuredAgentCommandSettings
    resolveCommand?: typeof resolveCliCommand
    homePath?: string
    dataDirectory: string | null
    preferManaged?: boolean
  }
): string {
  const homePath = env.HOME ?? env.USERPROFILE ?? options.homePath ?? homedir()
  const pathEnv = [env.PATH ?? env.Path, ...spec.installDirectories({ env, homePath })]
    .filter((entry): entry is string => Boolean(entry))
    .join(delimiter)
  const settings = spec.ignoreAgentCommandSetting ? {} : (options.commandSettings ?? {})
  const resolve = (searchPath: string, command = spec.command) =>
    resolveStructuredAgentCommand(
      spec.agent,
      settings,
      { pathEnv: searchPath, homePath },
      {
        command,
        ...(options.resolveCommand ? { resolve: options.resolveCommand } : {})
      }
    )
  const { managedRuntime } = spec
  const alternate = spec.alternateProgram?.command
  const findAlternate = () => {
    const found = alternate ? resolve(pathEnv, alternate) : null
    return found !== alternate ? found : null
  }
  if (spec.alternateProgram?.prefer && !options.preferManaged) {
    const preferred = findAlternate()
    if (preferred) {
      return preferred
    }
  }
  if (
    !managedRuntime ||
    (isTuiAgent(spec.agent) && hasExplicitTuiLaunchCommand(settings, spec.agent))
  ) {
    return resolve(pathEnv)
  }
  const pin = managedRuntime.pin()
  const root = options.dataDirectory && managedRuntime.root(options.dataDirectory)
  const release = root ? resolveInstalledRuntimeRelease(root, pin).release : null
  if (release) {
    return resolve(release.folder)
  }
  const found = resolve(pathEnv)
  const copy = found !== spec.command && copyBesidePinnedMembers(found, pin)
  if (copy) {
    return copy
  }
  return options.preferManaged ? spec.command : (findAlternate() ?? spec.command)
}

/** Whether `command` is a release the spec runs a structured chat on (true when it names none),
 *  and the version it printed. Asked only when the spec names releases or `wantVersion`. */
export async function probeAcpLaunchVersion(
  spec: AcpLaunchSpec,
  launch: { command: string; cwd: string; env: Record<string, string> },
  wantVersion: boolean,
  probe: typeof probeAgentCliVersion = probeAgentCliVersion
): Promise<{ supported: boolean; version: string | null }> {
  const { supportsVersion } = spec
  if (!supportsVersion && !wantVersion) {
    return { supported: true, version: null }
  }
  const seen: { version: string | null } = { version: null }
  const run = () =>
    probe(
      {
        program: launch.command,
        cwd: launch.cwd,
        env: launch.env,
        ...(spec.versionArgs ? { versionArgs: spec.versionArgs } : {})
      },
      (version) => {
        seen.version = version
        return supportsVersion?.(version) ?? true
      }
    )
  const start = pinDeclaredAcpProgramStart(spec)
  const answered = start ? await start(launch.command, run) : await run()
  // Without named releases a failed probe costs only what needed the version.
  return { supported: answered || !supportsVersion, version: answered ? seen.version : null }
}

/** Whether `command` is a release the spec runs a structured chat on; true when it names none. */
export async function acpLaunchVersionSupported(
  spec: AcpLaunchSpec,
  launch: { command: string; cwd: string; env: Record<string, string> },
  probe: typeof probeAgentCliVersion = probeAgentCliVersion
): Promise<boolean> {
  return (await probeAcpLaunchVersion(spec, launch, false, probe)).supported
}

/** The binary and environment any child of this agent runs under for `accountHome`: a session's
 *  launch and a catalog probe both resolve here, so neither can reach another account or install,
 *  and both reread the environment once when the program is missing from it. */
export function resolveAcpLaunchInvocation(
  spec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<{ command: string; env: Record<string, string>; envToDelete: string[] }> {
  return resolveAgainAfterRefreshOnMissingProgram(
    () => readAcpLaunchInvocation(spec, accountHome, deps),
    deps.refreshEnvironmentAfterMiss,
    { env: ({ env }) => env, cwd: deps.resolveWorkingDirectory }
  )
}

async function readAcpLaunchInvocation(
  spec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<{ command: string; env: Record<string, string>; envToDelete: string[] }> {
  const base = await deps.resolveEnvironment()
  const env: Record<string, string> = spec.account.environment(accountHome, {
    ...base,
    ...deps.resolveLaunchEnv?.(spec.agent)
  })
  const envToDelete = spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env) ?? []
  Object.assign(env, spec.env)
  const command = resolveAcpLaunchCommand(spec, env, {
    ...deps,
    ...(deps.resolveCommandSettings ? { commandSettings: deps.resolveCommandSettings() } : {})
  })
  return { command, env, envToDelete }
}

/** An ACP agent's part of a launch: its binary under the pinned account, the release check, the
 *  visuals skill, its arguments and the provider session to reattach. */
export function acpStructuredLaunchPart(
  spec: AcpLaunchSpec,
  deps: AcpStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return async (launchBasis, identity) => {
    const basis = consultPeerLaunchBasis(launchBasis)
    const { record } = basis
    const invocation: AcpLaunchInvocationDeps = {
      resolveEnvironment: basis.baseEnvironment,
      resolveLaunchEnv: () => basis.launchEnv(),
      resolveCommandSettings: basis.commandSettings,
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: basis.launchDirectory,
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      ...(deps.homePath ? { homePath: deps.homePath } : {}),
      ...(deps.inheritedEnv ? { inheritedEnv: deps.inheritedEnv } : {}),
      dataDirectory: deps.dataDirectory
    }
    const cwd = await basis.launchDirectory()
    let resolved = await resolveAcpLaunchInvocation(spec, record.accountHome, invocation)
    const preferred = acpLaunchSpecForProgram(spec, resolved.command)
    const preferredProbe =
      preferred !== spec && spec.alternateProgram?.prefer
        ? await probeAcpLaunchVersion(preferred, { ...resolved, cwd }, false, deps.probeVersion)
        : undefined
    if (preferredProbe && !preferredProbe.supported) {
      resolved = await resolveAcpLaunchInvocation(spec, record.accountHome, {
        ...invocation,
        preferManaged: true
      })
    }
    const { env, envToDelete, command } = resolved
    const program = acpLaunchSpecForProgram(spec, command)
    await spec.verifyLaunch?.({ command, cwd, env })
    const visuals = spec.visualsSkill ? await basis.visuals() : null
    // Asked for the agent's own channel first: the release check below can still take it away.
    const attempted = await basis.sharedSkills(
      spec.visualsSkill ? staticSharedSkillChannel(nativeChatSkillEngineFor(spec.agent)) : 'none'
    )
    const delivers = attempted?.view.entries.some(({ state }) => state === 'delivered') ?? false
    // Again at every launch: the binary on PATH may have changed since the chat was created.
    const launchVersion = preferredProbe?.supported
      ? preferredProbe
      : await probeAcpLaunchVersion(
          program,
          { command, cwd, env },
          visuals !== null || delivers,
          deps.probeVersion
        )
    if (!launchVersion.supported) {
      throw agentSessionRefusalError('structured_agent_session_unsupported', {
        reason: 'hostUnsupported'
      })
    }
    const bundle = attempted?.bundle ?? null
    const quirkySkills = visuals ? quirkySkillDelivery(visuals.skill, attempted) : null
    const skill =
      quirkySkills || bundle
        ? await loadAcpVisualsSkill(spec, deps, {
            sessionId: identity.sessionId,
            quirkySkills,
            bundle,
            version: launchVersion.version,
            env,
            envToDelete,
            inherited: deps.inheritedEnv ?? process.env
          })
        : null
    if (delivers && !skill) {
      await basis.sharedSkills('none', undefined, 'cli-version')
    }
    const visualsOn = skill ? visuals : null
    // The chat's own mode, as the host decided it for this start; a start naming none asks.
    const fullAccess = basis.permissionMode === 'full-access'
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    const readOnlyPeer =
      isConsultPeerRecord(record.peerOf) && spec.readOnlyPeerConfig !== undefined
        ? {
            configPath: await writeReadOnlyPeerConfig(
              deps.dataDirectory,
              spec.agent,
              spec.readOnlyPeerConfig
            )
          }
        : null
    const args = program.args({
      fullAccess,
      pluginDirs: skill?.pluginDirs ?? [],
      ...(readOnlyPeer ? { readOnlyPeer } : {})
    })
    const start = pinDeclaredAcpProgramStart(program)
    return {
      launch: {
        spec: program,
        command,
        args,
        ...(start ? { start } : {}),
        fullAccess,
        ...(launchVersion.version ? { version: launchVersion.version } : {}),
        ...(program.configureStartupModel && record.options
          ? { intendedOptions: record.options }
          : {}),
        ...(!isConsultPeerRecord(record.peerOf)
          ? { mcpWorkspaceId: record.location.workspaceId }
          : {}),
        resume: head
          ? {
              sessionId: head.handle.nativeId,
              ...(head.handle.resumeCursor !== undefined
                ? { cursor: head.handle.resumeCursor }
                : {}),
              key: agentSessionProviderHandleKey(head.handle),
              ...(spec.dialect.reopenMovesSession && head.origin === 'adopted'
                ? { requireRestore: true as const }
                : {}),
              mayBeUnsaved: () =>
                head.origin === 'created' &&
                nothingExchangedOn(deps.readJournal, identity.sessionId, head.handle.nativeId),
              unannouncedLosses: () =>
                unannouncedLosses(deps.readJournal, identity.sessionId, record.providerHandleChain)
            }
          : null
      },
      env: withNativeChatVisualsEnv({ ...env, ...skill?.env }, visualsOn),
      inheritedEnvToDelete: [
        ...STRUCTURED_CHILD_ENV_TO_DELETE,
        ...envToDelete,
        // Without visuals, a folder Quirky itself inherited (started from a chat) names another chat's.
        ...(visualsOn ? [] : [NATIVE_CHAT_SCRATCH_DIR_ENV]),
        LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
      ]
    }
  }
}

/** Where a read-only peer's config lives: Quirky's own data folder, never the workspace, so nothing
 *  the agent reads or writes there can loosen it. Replaced whole, so a launch never reads it torn. */
async function writeReadOnlyPeerConfig(
  dataDirectory: string,
  agent: string,
  config: string
): Promise<string> {
  const folder = join(dataDirectory, 'consult-peers')
  const path = join(folder, `${agent}-read-only.yml`)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const staged = `${path}.${randomUUID()}`
  await writeFile(staged, config, { mode: 0o600 })
  await rename(staged, path)
  return path
}

/** Proof the chat holds no turn of provider session `nativeId`; a journal that does not read whole,
 *  or does not read at all, proves nothing. */
function nothingExchangedOn(
  readJournal: AcpStructuredLaunchPartDeps['readJournal'],
  sessionId: string,
  nativeId: string
): boolean {
  let load: JournalLoad | null
  try {
    load = readJournal(sessionId)
  } catch {
    return false
  }
  if (!load) {
    return true
  }
  if (load.damage || load.newer) {
    return false
  }
  for (const item of load.state.items.values()) {
    const turn = readAgentJournalTurn(item.body)
    if (turn && isProviderTimelineTurnInNamespace(turn.turnId, nativeId)) {
      return false
    }
  }
  return true
}

/** Derived on every start, never stored: a row an attach failure dropped is written by the next
 *  start that succeeds. A journal that does not read whole proves nothing, so none is written. */
function unannouncedLosses(
  readJournal: AcpStructuredLaunchPartDeps['readJournal'],
  sessionId: string,
  chain: AgentSessionProviderHandleChain
): string[] {
  const lost = chain.flatMap((link) =>
    link.replaces?.reason === 'restore-failed' ? [link.replaces.key] : []
  )
  if (lost.length === 0) {
    return []
  }
  let load: JournalLoad | null
  try {
    load = readJournal(sessionId)
  } catch {
    return []
  }
  if (!load) {
    return lost
  }
  if (load.damage || load.newer) {
    return []
  }
  const written = new Set<string>()
  for (const itemId of load.state.items.keys()) {
    const identity = parseAgentJournalItemKey(itemId)
    const spelled =
      identity?.provider === 'legacy' ? spelledProviderTimelineItemKey(identity.recordId) : null
    if (spelled !== null) {
      written.add(spelled)
    }
  }
  // Any session's row counts: one an unused replacement wrote stays when the agent supersedes it.
  return lost.filter((key) => !written.has(providerTimelineKeyPart(acpSessionNotRestoredItem(key))))
}
