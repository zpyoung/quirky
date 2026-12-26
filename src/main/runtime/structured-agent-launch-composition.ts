// The one launch path every native-chat agent's resolver runs through. The shared steps live here:
// admitting the record, its launch directory, the base environment and the user's overlay, the
// chat's visuals, and sealing the child. An agent's own part never sets the directory or the
// sealed environment; it only adds what is that agent's.

import type { AgentSessionJournalIdentity } from '../../shared/agent-session-journal-types'
import type { AgentChatPermissionMode } from '../../shared/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { LegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { isIsolatedAgentSession } from '../../shared/agent-session-launch-bounds'
import { isNativeLocalLocation } from '../../shared/execution-host'
import type { StructuredAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { agentIsolationProblem } from '../native-chat/agent-isolation-support'
import { agentDrivesSession } from '../native-chat/agent-session-wire/structured-agent-session-provider-support'
import type { StructuredAgentCommandSettings } from '../native-chat/structured-agent-command-resolution'
import {
  createNativeChatVisualsDelivery,
  type NativeChatVisualsLaunch,
  type PrepareNativeChatVisuals
} from '../native-chat/native-chat-visuals-delivery'
import type {
  SharedSkillChannel,
  SharedSkillEngineHomes,
  SharedSkillLaunch,
  SharedSkillPickToUseReason
} from '../../shared/native-chat-shared-skills'
import {
  createSharedSkillPreparer,
  type PrepareSharedSkills
} from '../native-chat/shared-skills/shared-skill-launch'
import { resolveAgentSessionLaunchDirectory } from './agent-session-launch-directory'
import type { AgentSessionRecordStore } from './agent-session-record-store'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registrations'
import {
  sealStructuredSessionChild,
  withoutStructuredSessionCaller
} from './structured-session-child-env'
import type { WorktreePortBlock } from '../../shared/worktree/port-block-types'
import { applyPortBlockEnv } from '../ports/worktree-port-blocks'
import {
  applyDirectoryEnvironment,
  type DirectoryEnvironmentResolver
} from './direnv-directory-environment'

/** Where a launch's shared inputs come from. */
export type StructuredAgentLaunchSources = {
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'pinLaunchDirectory'>
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  /** The workspace's port block, which the child sees as PORT; absent leaves the environment as is. */
  resolveWorkspacePortBlock?: (workspaceId: string) => WorktreePortBlock | null
  resolveBaseEnvironment: () => Promise<Record<string, string>>
  /** The base environment with the user's overlay for `agent` laid over it. */
  resolveAgentEnvironment: (agent: string) => Promise<Record<string, string>>
  /** The user's per-agent environment overlay from settings. */
  resolveAgentLaunchEnv?: (agent: string) => Record<string, string>
  /** What the launch directory's own environment (its direnv `.envrc`) changes; laid over both
   *  environments, under the user's overlay. Absent, the folder changes nothing. */
  resolveDirectoryEnvironment?: DirectoryEnvironmentResolver
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  prepareVisuals?: PrepareNativeChatVisuals
  /** Prepares the chat's shared skills for one engine start; absent, no engine gets any. */
  prepareSharedSkills?: PrepareSharedSkills
  /** Records that an engine refused the skills it was handed, so the chat's sends fall back to
   *  pointers; absent records nothing. */
  markSharedSkillDeliveryRefused?: (sessionId: string) => void
  /** Rereads the base environment after a lookup that started at `askedAt` found no program in
   *  it; absent never retries. */
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
}

/** What an agent's part reads. Each read runs once, when the part first asks, so every agent keeps
 *  its own order: a refusal it states before reading the directory still leaves a floating record
 *  unpinned. */
export type StructuredAgentLaunchBasis = {
  /** Exists, belongs to this agent, runs on this host, and pins what this agent drives. */
  record: AgentSessionRecord
  launchDirectory(): Promise<string>
  baseEnvironment(): Promise<Record<string, string>>
  /** The user's overlay for this agent; empty when none. */
  launchEnv(): Record<string, string>
  /** The base environment with the user's overlay laid over it. */
  environment(): Promise<Record<string, string>>
  /** Null when the chat gets no visuals. */
  visuals(): Promise<NativeChatVisualsLaunch | null>
  /** The chat's shared skills as `channel` hands them to the engine, with the bundle built and the
   *  launch recorded in the session registry; null when none are prepared. Memoized per channel, so
   *  the first call's `accountHomes` is the one that counts. A part that learns its channel late
   *  (a version gate) may ask again with `none` and `cli-version`, which replaces the recorded
   *  launch and tells the menu why its skills are pick-to-use. */
  sharedSkills(
    channel: SharedSkillChannel,
    accountHomes?: Partial<SharedSkillEngineHomes>,
    noChannelReason?: SharedSkillPickToUseReason
  ): Promise<SharedSkillLaunch | null>
  /** The engine refused the skills `sharedSkills` handed it. */
  markSharedSkillDeliveryRefused(): void
  commandSettings(): StructuredAgentCommandSettings
  /** For a part that found no program: refreshes the environment, after which both environment
   *  reads return the refreshed one. Absent when the runtime never retries. */
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
  /** The permission mode the host decided this start runs with; absent asks. */
  permissionMode?: AgentChatPermissionMode
  selectedAccountHome?: LegacyAgentSessionAccountHome
}

export type StructuredLaunchRequest = {
  identity: AgentSessionJournalIdentity
  /** The reservation's token, which the seal hands the child. */
  spawnToken: string
  permissionMode?: AgentChatPermissionMode
  selectedAccountHome?: LegacyAgentSessionAccountHome
}

/** What the composition sets on a launch; an agent's part never does. */
type ComposedLaunchFields = 'cwd' | 'env' | 'envToDelete' | 'commandEnv'

export type StructuredAgentLaunchPart<L> = {
  launch: Omit<L, ComposedLaunchFields>
  /** Where the child runs instead of `launchDirectory`, such as a delegated task's own copy. */
  directory?: string
  /** The agent's environment, before the seal names the child. */
  env: Record<string, string>
  /** Inherited keys this agent's child must not keep; required, so an agent states even none. */
  inheritedEnvToDelete: readonly string[]
  /** See `sealStructuredSessionChild`. */
  cliRuntimeCommand?: string
}

/** An agent's own part of a launch; it sees the session, never the spawn token. */
export type StructuredAgentLaunchPartResolver<L> = (
  basis: StructuredAgentLaunchBasis,
  identity: AgentSessionJournalIdentity
) => Promise<StructuredAgentLaunchPart<L>>

export type ComposedStructuredLaunch<L> = Omit<L, ComposedLaunchFields> & {
  cwd: string
  env: Record<string, string>
  envToDelete: string[]
  /** See `SealedStructuredSessionChild`; absent from a read, which seals no child. */
  commandEnv?: Record<string, string>
}

/** The child to spawn, sealed with the reservation's token. */
export type StructuredAgentLaunchResolver<L> = (
  request: StructuredLaunchRequest
) => Promise<ComposedStructuredLaunch<L>>

/** The same launch for a read that starts no child: the agent's own env, unsealed. */
export type StructuredAgentLaunchReader<L> = (
  identity: AgentSessionJournalIdentity
) => Promise<ComposedStructuredLaunch<L>>

function once<T>(read: () => T): () => T {
  let result: { value: T } | null = null
  return () => (result ??= { value: read() }).value
}

function admittedRecord(
  definition: StructuredAgentDefinition,
  store: StructuredAgentLaunchSources['store'],
  sessionId: string
): AgentSessionRecord {
  const record = store.getRecord(sessionId)
  if (!record) {
    throw new Error(`no durable agent-session record for ${sessionId}`)
  }
  if (record.provider !== definition.agent) {
    throw new Error(`session ${sessionId} is a ${record.provider} session`)
  }
  const notIsolated = isIsolatedAgentSession(record) && agentIsolationProblem(definition.agent)
  if (notIsolated) {
    throw new AgentSessionPreSpawnError(new Error(notIsolated), { reason: 'isolationUnavailable' })
  }
  const { location } = record
  // A session pinned elsewhere belongs to that host's runtime; starting it here would put a second
  // writer on the same provider session.
  if (!isNativeLocalLocation(location)) {
    throw new Error(
      `${definition.agent} structured sessions run on the local host, not ${location.executionHostId}`
    )
  }
  const agents = { definition: (agent: string) => (agent === definition.agent ? definition : null) }
  if (!agentDrivesSession(agents, record)) {
    const pin = definition.accountHomeVariable ?? definition.accountLocatorKind
    throw new Error(
      `session ${sessionId}'s account home or handles are not ${definition.agent}'s: its sessions pin ${pin} and hold ${definition.handleTransport} handles`
    )
  }
  return record
}

async function composedPart<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>,
  identity: AgentSessionJournalIdentity,
  permissionMode?: AgentChatPermissionMode,
  selectedAccountHome?: LegacyAgentSessionAccountHome
): Promise<StructuredAgentLaunchPart<L> & { cwd: string }> {
  const record = admittedRecord(definition, sources.store, identity.sessionId)
  const launchEnv = once(() => sources.resolveAgentLaunchEnv?.(definition.agent) ?? {})
  const launchDirectory = once(() => resolveAgentSessionLaunchDirectory(sources, record))
  const readEnvironments = () => {
    const base = once(sources.resolveBaseEnvironment)
    const resolveDirectory = sources.resolveDirectoryEnvironment
    const directoryDiff = once(async () =>
      resolveDirectory ? await resolveDirectory(await launchDirectory(), await base()) : null
    )
    return {
      base: once(async () => applyDirectoryEnvironment(await base(), await directoryDiff())),
      agent: once(async () => {
        const diff = await directoryDiff()
        const agent = await sources.resolveAgentEnvironment(definition.agent)
        return diff ? { ...applyDirectoryEnvironment(agent, diff), ...launchEnv() } : agent
      })
    }
  }
  let environments = readEnvironments()
  const refresh = sources.refreshAfterMissingProgram
  const visuals = once(async () => (await sources.prepareVisuals?.(record.sessionId)) ?? null)
  const sharedByChannel = new Map<string, Promise<SharedSkillLaunch | null>>()
  const basis: StructuredAgentLaunchBasis = {
    record,
    launchDirectory,
    baseEnvironment: () => environments.base(),
    launchEnv,
    environment: () => environments.agent(),
    visuals,
    sharedSkills: (channel, accountHomes, noChannelReason) => {
      const prepare = sources.prepareSharedSkills
      if (!prepare) {
        return Promise.resolve(null)
      }
      const memoKey = `${channel}:${noChannelReason ?? ''}`
      const known = sharedByChannel.get(memoKey)
      if (known) {
        return known
      }
      const prepared = (async () =>
        prepare({
          record,
          launchDirectory: await launchDirectory(),
          channel,
          ...(noChannelReason ? { noChannelReason } : {}),
          quirkySkillsRoot: (await visuals())?.skill.skillsRoot ?? null,
          ...(accountHomes ? { accountHomes } : {})
        }))()
      sharedByChannel.set(memoKey, prepared)
      return prepared
    },
    markSharedSkillDeliveryRefused: () =>
      sources.markSharedSkillDeliveryRefused?.(record.sessionId),
    commandSettings: once(() => sources.resolveCommandSettings?.() ?? {}),
    ...(refresh
      ? {
          refreshAfterMissingProgram: async (askedAt) => {
            await refresh(askedAt)
            environments = readEnvironments()
          }
        }
      : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(selectedAccountHome ? { selectedAccountHome } : {})
  }
  const composed = await part(basis, identity)
  return { ...composed, cwd: composed.directory ?? (await basis.launchDirectory()) }
}

export function composeStructuredLaunch<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>,
  sharedToolProcess?: true
): StructuredAgentLaunchResolver<L> {
  return async ({ identity, spawnToken, permissionMode, selectedAccountHome }) => {
    const { launch, cwd, env, inheritedEnvToDelete, cliRuntimeCommand } = await composedPart(
      definition,
      sources,
      part,
      identity,
      permissionMode,
      selectedAccountHome
    )
    const child = sealStructuredSessionChild({
      sessionId: identity.sessionId,
      spawnToken,
      env: withWorkspacePortBlock(sources, identity.sessionId, env),
      inheritedEnvToDelete,
      ...(cliRuntimeCommand ? { cliRuntimeCommand } : {})
    })
    if (sharedToolProcess) {
      return { ...launch, cwd, ...withoutStructuredSessionCaller(child) }
    }
    return {
      ...launch,
      cwd,
      env: child.env,
      envToDelete: child.envToDelete,
      commandEnv: child.commandEnv
    }
  }
}

function withWorkspacePortBlock(
  sources: StructuredAgentLaunchSources,
  sessionId: string,
  env: Record<string, string>
): Record<string, string> {
  const workspaceId = sources.store.getRecord(sessionId)?.location.workspaceId
  if (!sources.resolveWorkspacePortBlock || !workspaceId) {
    return env
  }
  return applyPortBlockEnv(env, sources.resolveWorkspacePortBlock(workspaceId))
}

export function composeStructuredLaunchRead<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>
): StructuredAgentLaunchReader<L> {
  return async (identity) => {
    const { launch, cwd, env, inheritedEnvToDelete } = await composedPart(
      definition,
      sources,
      part,
      identity
    )
    return { ...launch, cwd, env, envToDelete: [...inheritedEnvToDelete] }
  }
}

/** The shared launch inputs of the runtime an agent's adapter is built in. */
export function structuredAgentLaunchSources(
  context: Pick<StructuredAgentAdapterContext, 'deps' | 'store' | 'environment'>
): StructuredAgentLaunchSources {
  const { deps } = context
  return {
    store: context.store,
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(deps.resolveWorkspacePortBlock
      ? { resolveWorkspacePortBlock: deps.resolveWorkspacePortBlock }
      : {}),
    resolveBaseEnvironment: context.environment.resolveBaseEnvironment,
    resolveAgentEnvironment: context.environment.resolveAgentEnvironment,
    refreshAfterMissingProgram: context.environment.refreshAfterMissingProgram,
    ...(deps.resolveAgentLaunchEnv ? { resolveAgentLaunchEnv: deps.resolveAgentLaunchEnv } : {}),
    ...(deps.resolveDirectoryEnvironment
      ? { resolveDirectoryEnvironment: deps.resolveDirectoryEnvironment }
      : {}),
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {}),
    // Wired by the real hosts only, so a test runtime never loads the bundled skill.
    ...(deps.nativeChatVisuals
      ? {
          prepareVisuals: createNativeChatVisualsDelivery({
            stateDirectory: deps.stateDirectory,
            logger: deps.logger,
            isEnabled: deps.nativeChatVisuals.isEnabled
          })
        }
      : {}),
    // Wired by the real hosts only, so a test runtime never scans the user's skill folders.
    ...(deps.nativeChatSharedSkills
      ? {
          prepareSharedSkills: createSharedSkillPreparer({
            stateDirectory: deps.stateDirectory,
            unsharedSkillPaths: deps.nativeChatSharedSkills.unsharedSkillPaths,
            registry: deps.nativeChatSharedSkills.registry
          }),
          markSharedSkillDeliveryRefused: (sessionId: string) =>
            deps.nativeChatSharedSkills?.registry.markDeliveryRefused(sessionId)
        }
      : {})
  }
}
