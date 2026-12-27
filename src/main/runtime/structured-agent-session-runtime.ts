// Where the structured agent-session wire becomes a live host on this runtime.
//
// Built on the first `agentSession.*` call rather than at startup: the record
// store and the journal live under the profile's user-data path, which is not
// final until Electron is ready, and a runtime that never serves a structured
// session should not pay for a store it will never read. The slot the RPC layer
// reads is module-level for the same reason the registry is — the runtime
// service is already far past its size budget.
//
// A process whose journal will not open installs none and answers every
// structured request with the refusal that says why.

import type { AgentSessionAccountKind } from '../../shared/agent-session-availability'
import type { StructuredAgentSessionTransportOverrides } from './structured-agent-session-transport-overrides'
import { homedir } from 'node:os'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { AgentSessionResumeTrigger } from '../../shared/agent-session-resume-marker'
import type { StructuredAttentionMobileDelivery } from './structured-agent-session-mobile-attention'
import {
  structuredAgentSessionTeardownTrigger,
  tearDownRuntime,
  type InstalledRuntime
} from './structured-agent-session-runtime-teardown'
import type { ChatContextResources } from '../native-chat/chat-context/chat-context'
import type { ChatPayer } from '../native-chat/chat-payer'
import type {
  OwnerApprovalsPort,
  PluginOwnerApprovalBroker
} from '../plugins/plugin-owner-approvals'
import { chatTurnTraces } from '../trace-observation/chat-turn-trace'
import { observedJournalTraces } from '../trace-observation/observed-journal-traces'
import type { TraceObservationService } from '../trace-observation/trace-observation-service'
import { AgentSessionRecoveryCapsule } from './agent-session-recovery-capsule'
import type { StructuredAgentCommandSettings } from '../native-chat/structured-agent-command-resolution'
import type { PiProgressMode } from '../pi/rpc-progress-recovery'
import {
  StructuredAgentSessionHost,
  type StructuredAgentSessionHostDeps
} from '../native-chat/agent-session-wire/structured-agent-session-host'
import { StructuredAgentSessionAdapterRouter } from '../native-chat/agent-session-wire/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { createLimitedChatEndings } from './limited-chat-ending'
import {
  installAgentSessionAttachments,
  stopAgentSessionAttachments
} from './structured-agent-session-attachment-wiring'
import {
  openAgentSessionRecordStoreOnce,
  releaseAgentSessionRecordStore,
  type OpenedAgentSessionRecordStore
} from './agent-session-record-store-slot'
import {
  createStructuredAgentSessionOwnerProbe,
  createStructuredAgentSessionOwnerProbes
} from './structured-agent-session-owner-probe'
import type { NativeChatShellEnvironmentPolicy } from '../../shared/native-chat-shell-environment'
import { createStructuredAgentEnvironmentResolvers } from './structured-agent-shell-environment'
import type { ClaudeStructuredAuthPolicy } from '../claude-accounts/claude-structured-auth-policy'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'
import { structuredAgentRoster } from './structured-agent-roster'
import {
  createStructuredAgentSessionRosterHost,
  type StructuredAgentSessionRosterHost
} from './structured-agent-session-roster-host'
import { createStructuredAgentSessionLifecycleDelivery } from './structured-agent-session-lifecycle-delivery'
import { createStructuredAgentSessionDispatchFollowUps } from './structured-agent-session-dispatch-followups'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../native-chat/agent-session-wire/structured-agent-session-logger'
import {
  modelCatalogHostDeps,
  type RuntimeAgentAccountHomeResolver
} from './structured-agent-model-catalog-wiring'
import type { ClaudeCliFlagSupport } from '../claude/claude-cli-flag-support'
import { migrateLegacyNativeChatVisualsFolders } from '../native-chat/native-chat-scratch-folder-migration'
import { scheduleNativeChatVisualsSweep } from '../native-chat/native-chat-visuals-sweep'
import { startKeptOutputSweeps } from '../pi/harness-bridge/kept-output-sweep'
import type { WorktreePortBlock } from '../../shared/worktree/port-block-types'
import { piDurableHome, sweepPiDurableChatFolders } from '../pi-durable/durable-session-storage'
import { sweepSharedSkillBundles } from '../native-chat/shared-skills/shared-skill-bundle'
import type { SharedSkillSessionRegistry } from '../native-chat/shared-skills/shared-skill-session-registry'
import { resolveNativeChatVisualsSkillLocation } from '../native-chat/native-chat-visuals-skill-location'
import type { StructuredAgentSessionSharedSkillsDeps } from '../native-chat/agent-session-wire/structured-agent-session-shared-skills'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { DirectoryEnvironmentResolver } from './direnv-directory-environment'
import type { HostUnsavedTextGateway } from '../native-chat/turn-review/unsaved-text/unsaved-text-gateway'
import { switchAccountHomeResolves } from './structured-agent-switch-account'
import { offerAvatarTurnCompletion } from '../avatar/avatar-started-work'
import type {
  AgentSessionStatusSummary,
  AgentSessionTurnCompletionEvent
} from '../../shared/agent-session-wire'

/** Tells `listener` when a progress-mode setting may have changed; returns the unsubscribe. */
export function onPiProgressModeChanged(
  store: {
    onSettingsChanged?: (
      listener: (updates: Partial<GlobalSettings>) => void
    ) => (() => void) | undefined
  },
  listener: () => void
): () => void {
  const stop = store.onSettingsChanged?.((updates) => {
    if (
      updates.piBoltProgressObservation !== undefined ||
      updates.piBoltProgressAdvice !== undefined ||
      updates.piBoltProgressRecovery !== undefined
    ) {
      listener()
    }
  })
  return stop ?? (() => {})
}

export type StructuredAgentSessionRuntimeDeps = StructuredAgentSessionTransportOverrides & {
  /** Host state root. The record store and the journal database both hang off it. */
  stateDirectory: string
  /** Execution host this runtime *is*. A record pinned elsewhere is not ours to
   *  probe and not ours to spawn for. */
  hostId: string
  /** Key id this host's claims are minted under. */
  claimKeyId: string
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  hasWorkingTerminalAgent?: (workspaceId: string) => Promise<boolean>
  /** See `StructuredAgentSessionHostDeps`. */
  contextResources?: ChatContextResources
  /** This host's Observe, once it started. Absent, chats read as not observed. */
  traceObservation?: () => TraceObservationService | undefined
  /** See `StructuredAgentSessionHostDeps`. */
  chatPayer?: ChatPayer
  resolveWorkspaceProject?: StructuredAgentSessionHostDeps['resolveWorkspaceProject']
  knowledgeSources?: StructuredAgentSessionHostDeps['knowledgeSources']
  /** Unsaved text and editor saves in open windows; see `StructuredAgentSessionHostDeps`. */
  unsavedText?: HostUnsavedTextGateway
  /** The workspace's reserved port block; see `StructuredAgentLaunchSources`. */
  resolveWorkspacePortBlock?: (workspaceId: string) => WorktreePortBlock | null
  resolveCodexCommand?: (options?: { pathEnv?: string | null; homePath?: string }) => string
  resolveClaudeCommand?: (options?: { pathEnv?: string | null; homePath?: string }) => string
  /** Which version-gated flags a Claude CLI takes; absent never passes one. */
  claudeCliFlags?: ClaudeCliFlagSupport
  /** Gives each chat a scratch folder and the visuals skill that teaches it, and sweeps folders
   *  whose chat is gone. Wired by the real hosts only, so a test runtime never loads the bundled
   *  skill. */
  nativeChatVisuals?: {
    /** Read this host's preference when a chat starts a provider process. */
    isEnabled: () => boolean
  }
  /** Pi-Bolt progress mode, read when a Pi chat starts and again at each turn boundary. Wired by the real host only. */
  piProgressMode?: () => PiProgressMode
  /** Told when the progress mode setting may have changed, so live Pi chats revoke promptly. */
  onPiProgressModeChanged?: (listener: () => void) => () => void
  /** Hands every engine start the skills Quirky shares across engines, and sweeps the bundles of
   *  chats that are gone. Wired by the real hosts only, so a test runtime never scans the user's
   *  skill folders. */
  nativeChatSharedSkills?: {
    /** SKILL.md paths the owner switched off; read when a chat starts a provider process. */
    unsharedSkillPaths: () => readonly string[]
    /** Fires when the owner changes which skills are shared; returns the unsubscribe. */
    onUnsharedSkillPathsChange: (listener: () => void) => () => void
    registry: SharedSkillSessionRegistry
  }
  /** Starts an agent whose own saved work is due with no client and no message. Wired by the real
   *  hosts only, so a test runtime starts nothing it did not ask for. */
  goesOnWithSavedWork?: true
  /** The owner-approval broker and its Needs You surface, for host-side submissions (Pi Durable
   *  writes). Late-bound: the broker is bound after this runtime exists. */
  ownerApprovals?: {
    broker: () => PluginOwnerApprovalBroker | null
    attention: () => OwnerApprovalsPort | undefined
  }
  /** See `StructuredAgentSessionHostDeps.onChecklistPublished`. */
  onChecklistPublished?: StructuredAgentSessionHostDeps['onChecklistPublished']
  /** Required, and asserted at install time — saved Arguments must never be silently omitted. */
  resolveLaunchArgs: (provider: AgentSessionRecord['provider']) => Promise<string[]> | string[]
  /** Required, and asserted at install time — an absent policy must not degrade to a guess. */
  resolveClaudeAuthPolicy: () => Promise<ClaudeStructuredAuthPolicy> | ClaudeStructuredAuthPolicy
  /** What a chat saved before its agent had modes ran with; fills that chat's mode once. */
  resolveAgentFullAccess?: (agent: string) => boolean
  /** The user's per-agent environment overlay from settings, laid over every agent's base env. */
  resolveAgentLaunchEnv?: (agent: string) => Record<string, string>
  /** A chat's launch folder's own environment changes. Wired by the real hosts only, so a test
   *  runtime never runs the user's direnv. */
  resolveDirectoryEnvironment?: DirectoryEnvironmentResolver
  /** The settings a per-agent Command override is read from, for the same agents. */
  resolveAgentCommandSettings?: () => StructuredAgentCommandSettings
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  /** Which login-shell variables Codex and Claude children inherit; absent inherits all. */
  resolveShellEnvironmentPolicy?: () => NativeChatShellEnvironmentPolicy
  /** Where every failure the runtime and its host carry on past is reported. Required, so no path
   *  can drop one: the desktop and headless hosts both pass the trace-file logger. */
  logger: StructuredAgentSessionLogger
  /** Every structured-session status projection, for host-side reactions such as the first-work
   *  workspace rename that CLI agents get from their hooks. */
  onSessionStatusChanged?: StructuredAgentSessionHostDeps['onSessionStatusChanged']
  /** The agent-status store; see `StructuredAgentSessionHostDeps.statusSink`. */
  statusSink?: StructuredAgentSessionHostDeps['statusSink']
  conversationNaming?: StructuredAgentSessionHostDeps['conversationNaming']
  /** See `StructuredAgentSessionHostDeps.takesViewAnswers`. */
  takesViewAnswers?: StructuredAgentSessionHostDeps['takesViewAnswers']
  /** See `StructuredAgentSessionHostDeps.hasOpenDispatch`. */
  hasOpenDispatch?: StructuredAgentSessionHostDeps['hasOpenDispatch']
  chatAccounts?: StructuredAgentSessionHostDeps['chatAccounts']
  resolveCodexAccountKind?: (home: string) => AgentSessionAccountKind | undefined
  /** Launch prep's sync for a probed home; see `CodexModelCatalogProbeDeps.prepareHome`. */
  prepareCodexCatalogProbeHome?: (homePath: string) => void
  /** See `StructuredAgentSessionHostDeps.onSessionTabHidden`. */
  onSessionTabHidden?: StructuredAgentSessionHostDeps['onSessionTabHidden']
  /** Host-owned phone delivery and reconciliation from the current journal projection. */
  attentionDelivery?: StructuredAttentionMobileDelivery
  /** Every live turn completion and pending prompt, with the host's status at that edge. */
  onTurnAttention?: (
    event: AgentSessionTurnCompletionEvent,
    readStatus: (sessionId: string) => AgentSessionStatusSummary | undefined
  ) => void
  /** The account home a structured launch would pin right now, for catalog
   *  reads with no session record. Absent disables the catalog surface. */
  resolveAgentAccountHome?: RuntimeAgentAccountHomeResolver
}

let installing: Promise<InstalledRuntime> | null = null

/** Thrown when the host is installed without a Claude auth policy resolver. */
export const CLAUDE_STRUCTURED_AUTH_POLICY_REQUIRED =
  'structured agent-session host requires a Claude auth policy resolver'

export const STRUCTURED_AGENT_LAUNCH_ARGS_REQUIRED =
  'structured agent-session host requires a launch arguments resolver'

/** Thrown when the host is installed without a logger: every failure it carries on past would
 *  otherwise reach nobody. */
export const STRUCTURED_AGENT_SESSION_LOGGER_REQUIRED =
  'structured agent-session host requires a logger'

/**
 * Runtimes whose teardown did not finish. `installing` is cleared regardless so
 * nothing new attaches, but dropping the runtime as well would strand every
 * conversation the host kept indexed for a retry — and the journal connection,
 * which closes only once they are settled — so a later stop retries them here.
 */
const pendingTeardown = new Set<InstalledRuntime>()

const hostInstalledListeners = new Set<() => void>()

/** Told each time a host is installed: a new host carries none of the previous one's subscribers. */
export function onStructuredAgentSessionHostInstalled(listener: () => void): () => void {
  hostInstalledListeners.add(listener)
  return () => {
    hostInstalledListeners.delete(listener)
  }
}

export function ensureStructuredAgentSessionHost(
  deps: StructuredAgentSessionRuntimeDeps
): Promise<StructuredAgentSessionHost> {
  // A failed open must not poison the slot forever — the next call retries.
  installing ??= install(deps).catch((error) => {
    installing = null
    throw error
  })
  return installing.then((installed) => installed.host)
}

/** Resolves once every provider exit observed so far has been published by its
 *  adapter and reconciled by the host. Nothing is installed, nothing to wait on.
 *
 *  This is the only handle onto that barrier: reconciliation is driven by exit
 *  callbacks, so a caller that needs the settled lease — rather than the one the
 *  exit is still being reconciled out of — has no other way to know it landed. */
export async function waitForStructuredAgentSessionRecovery(): Promise<void> {
  const installed = await installing?.catch(() => null)
  await installed?.waitForRecovery()
}

/** Drops the host and reaps every Codex child under it. Runtime teardown and
 *  test isolation take the same path, so neither can leave a live app-server.
 *
 *  A teardown that fails is RETRIED by the next stop rather than forgotten: the
 *  host keeps every conversation it could not settle, and this is the only handle
 *  onto that host once the module slot is cleared. */
export async function stopStructuredAgentSessionRuntime(options?: {
  trigger?: AgentSessionResumeTrigger
}): Promise<void> {
  const trigger = options?.trigger ?? structuredAgentSessionTeardownTrigger()
  const pending = installing
  installing = null
  setStructuredAgentSessionHost(null)
  stopAgentSessionAttachments()
  const outstanding = [...pendingTeardown]
  pendingTeardown.clear()
  const installed = pending ? await pending.catch(() => null) : null
  if (installed) {
    outstanding.push(installed)
  }
  // A store admission opened with no host built on it has no teardown to close its database.
  const recordStore = await releaseAgentSessionRecordStore()
  if (
    recordStore &&
    !outstanding.some((runtime) => runtime.journalDatabase === recordStore.journalDatabase)
  ) {
    recordStore.journalDatabase.close()
  }
  const failures: unknown[] = []
  for (const runtime of outstanding) {
    try {
      await tearDownRuntime(runtime, trigger)
    } catch (error) {
      pendingTeardown.add(runtime)
      failures.push(error)
    }
  }
  await agentModelCatalogStore.flushPersistence()
  if (failures.length === 1) {
    throw failures[0]
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, 'structured agent-session runtime teardown failed')
  }
}

/**
 * Subscribes `listener` to the owner's skill-sharing switches: it runs only when a settings update
 * carries `nativeChatUnsharedSkills`, and the returned function stops it. A store without change
 * events never fires.
 */
export function onNativeChatUnsharedSkillPathsChange(
  store: {
    onSettingsChanged?: (listener: (updates: Partial<GlobalSettings>) => void) => () => void
  },
  listener: () => void
): () => void {
  return (
    store.onSettingsChanged?.((updates) => {
      if ('nativeChatUnsharedSkills' in updates) {
        listener()
      }
    }) ?? (() => {})
  )
}

/** What the host's skill catalog reads from the runtime, shaped to match what the launch side uses. */
async function hostSharedSkillsDeps(
  deps: StructuredAgentSessionRuntimeDeps
): Promise<Pick<StructuredAgentSessionHostDeps, 'sharedSkills'>> {
  const shared = deps.nativeChatSharedSkills
  if (!shared) {
    return {}
  }
  const visuals = deps.nativeChatVisuals
  const skillsRoot = visuals
    ? ((await resolveNativeChatVisualsSkillLocation())?.skillsRoot ?? null)
    : null
  return {
    sharedSkills: {
      registry: shared.registry,
      unsharedSkillPaths: shared.unsharedSkillPaths,
      onUnsharedSkillPathsChange: shared.onUnsharedSkillPathsChange,
      quirkySkillsRoot: () => (visuals?.isEnabled() ? skillsRoot : null),
      homeDir: homedir()
    } satisfies StructuredAgentSessionSharedSkillsDeps
  }
}

function unsavedTextHostDeps(
  gateway: HostUnsavedTextGateway | undefined
): Pick<StructuredAgentSessionHostDeps, 'unsavedText' | 'editorSavesDuring'> {
  return gateway
    ? {
        unsavedText: gateway,
        editorSavesDuring: (workspaceId, from, to) =>
          gateway.editorSavesDuring(workspaceId, from, to).map(({ name }) => name)
      }
    : {}
}

async function install(deps: StructuredAgentSessionRuntimeDeps): Promise<InstalledRuntime> {
  // A default policy could attribute sign-in failures to the wrong account.
  if (typeof deps.resolveClaudeAuthPolicy !== 'function') {
    throw new Error(CLAUDE_STRUCTURED_AUTH_POLICY_REQUIRED)
  }
  if (typeof deps.resolveLaunchArgs !== 'function') {
    throw new Error(STRUCTURED_AGENT_LAUNCH_ARGS_REQUIRED)
  }
  const declared: Partial<StructuredAgentSessionLogger> | undefined = deps.logger
  if (typeof declared?.warn !== 'function' || typeof declared.error !== 'function') {
    throw new Error(STRUCTURED_AGENT_SESSION_LOGGER_REQUIRED)
  }
  const logger = neverThrowingStructuredAgentSessionLogger(deps.logger)
  // The store launch admission may already have opened; a failed install leaves it to that slot.
  const recordStore = await openAgentSessionRecordStoreOnce({
    stateDirectory: deps.stateDirectory,
    hostId: deps.hostId,
    logger
  })
  try {
    // Without the Arguments source there is nothing to fill from; missing modes run Ask.
    if (deps.resolveAgentFullAccess) {
      await recordStore.store.backfillChatPermissionModes(deps.resolveAgentFullAccess)
    }
  } catch (error) {
    // Missing choices safely run Ask; the next host install retries this pass.
    logger.warn('saving existing chat permission choices failed', {
      scope: 'permission-mode-backfill',
      error
    })
  }
  // Before the host serves reads: a chat opened right after an update finds its visuals in place.
  await migrateLegacyNativeChatVisualsFolders(deps.stateDirectory, logger)
  return await installOnJournal({ ...deps, logger }, recordStore)
}

async function installOnJournal(
  deps: StructuredAgentSessionRuntimeDeps,
  { journalDatabase, store }: OpenedAgentSessionRecordStore
): Promise<InstalledRuntime> {
  const envResolvers = createStructuredAgentEnvironmentResolvers(deps)
  let host: StructuredAgentSessionHost | null = null
  let rosterHost: StructuredAgentSessionRosterHost | null = null
  const lifecycle = createStructuredAgentSessionLifecycleDelivery({
    handle: (event) => host?.handleAdapterEvent(event),
    logger: deps.logger,
    // An agent that publishes an observed exit only after its own close work drains it here.
    drainObservedExits: async () => rosterHost?.drainObservedExits()
  })
  const context: StructuredAgentAdapterContext = {
    deps,
    store,
    journalDatabase,
    environment: envResolvers,
    deliverLifecycle: lifecycle.deliver,
    followUps: createStructuredAgentSessionDispatchFollowUps({
      host: () => host,
      logger: deps.logger
    }),
    host: () => host
  }
  // Loading the registrations gives each built-in on the roster its adapter factory.
  await import('./structured-agent-runtime-registrations')
  const agents = new StructuredAgentRegistry([])
  // Before the adapters exist, so a failure here leaves none behind.
  const hostExtras = {
    ...(await hostSharedSkillsDeps(deps)),
    ...(await modelCatalogHostDeps({
      store,
      agents,
      roster: structuredAgentRoster,
      deps,
      environment: envResolvers
    }))
  }
  const mounted = createStructuredAgentSessionRosterHost({
    context,
    agents,
    listRecords: () => store.listRecords()
  })
  rosterHost = mounted
  const detachRoster = structuredAgentRoster.attach(mounted)
  const adapter = new StructuredAgentSessionAdapterRouter(agents, () => mounted.closeAll())
  host = new StructuredAgentSessionHost({
    store,
    adapter,
    agents,
    recoveryCapsule: new AgentSessionRecoveryCapsule(deps.stateDirectory),
    journalDatabase,
    ...(deps.contextResources ? { contextResources: deps.contextResources } : {}),
    ...(deps.chatPayer ? { chatPayer: deps.chatPayer } : {}),
    ...(deps.traceObservation
      ? {
          chatTurnTrace: chatTurnTraces({
            service: deps.traceObservation,
            record: (sessionId) => store.getRecord(sessionId) ?? null
          }),
          journalTraceObserver: observedJournalTraces({
            service: deps.traceObservation,
            record: (sessionId) => store.getRecord(sessionId) ?? null,
            log: (message, error) => deps.logger.warn(message, { scope: 'journal-trace', error })
          })
        }
      : {}),
    ...(deps.resolveWorkspaceProject
      ? { resolveWorkspaceProject: deps.resolveWorkspaceProject }
      : {}),
    ...(deps.knowledgeSources ? { knowledgeSources: deps.knowledgeSources } : {}),
    claimKeyId: deps.claimKeyId,
    probeOwner: createStructuredAgentSessionOwnerProbe(deps.hostId),
    probeOwners: createStructuredAgentSessionOwnerProbes(deps.hostId),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(deps.chatAccounts ? { chatAccounts: deps.chatAccounts } : {}),
    chatLimits: createLimitedChatEndings(getStructuredAgentSessionHost),
    ...(deps.resolveAgentAccountHome
      ? {
          queuedHarnessSwitch: {
            resolveAccountHome: deps.resolveAgentAccountHome,
            accountHomeResolves: switchAccountHomeResolves
          }
        }
      : {}),
    ...(deps.hasWorkingTerminalAgent
      ? { hasWorkingTerminalAgent: deps.hasWorkingTerminalAgent }
      : {}),
    logger: deps.logger,
    ...unsavedTextHostDeps(deps.unsavedText),
    ...(deps.onSessionStatusChanged ? { onSessionStatusChanged: deps.onSessionStatusChanged } : {}),
    ...(deps.statusSink ? { statusSink: deps.statusSink } : {}),
    ...(deps.conversationNaming ? { conversationNaming: deps.conversationNaming } : {}),
    ...(deps.takesViewAnswers ? { takesViewAnswers: deps.takesViewAnswers } : {}),
    ...(deps.hasOpenDispatch ? { hasOpenDispatch: deps.hasOpenDispatch } : {}),
    ...(deps.startupLimits ? { startupLimits: deps.startupLimits } : {}),
    ...(deps.onSessionTabHidden ? { onSessionTabHidden: deps.onSessionTabHidden } : {}),
    ...(deps.onChecklistPublished ? { onChecklistPublished: deps.onChecklistPublished } : {}),
    ...hostExtras
  })
  if (deps.attentionDelivery) {
    const installed = host
    const delivery = deps.attentionDelivery
    // Lives exactly as long as the host: teardown drops the host and its subscribers together.
    installed.subscribeTurnCompletions({
      id: 'host-attention-delivery',
      includePrompts: true,
      emit: (event) => {
        if (event.type === 'end') {
          return
        }
        const sessionId =
          event.type === 'prompt' ? event.prompt.sessionId : event.completion.sessionId
        delivery.deliver(event, installed.readStatusSummary(sessionId))
      },
      onState: delivery.reconcile
    })
  }
  if (deps.onTurnAttention) {
    const installed = host
    const onTurnAttention = deps.onTurnAttention
    installed.subscribeTurnCompletions({
      id: 'host-turn-attention',
      includePrompts: true,
      emit: (event) => onTurnAttention(event, installed.readStatusSummary)
    })
  }
  const reportingHost = host
  reportingHost.subscribeTurnCompletions({
    id: 'avatar-started-turns',
    emit: (event) => {
      void offerAvatarTurnCompletion(event, (sessionId) => reportingHost.journalSnapshot(sessionId))
    }
  })
  // The host starts with its runtime, local or remote, so this is the runtime-start listing.
  const modelCatalog = host.deps.modelCatalog
  void modelCatalog?.prewarm()
  installAgentSessionAttachments({
    stateDirectory: deps.stateDirectory,
    store,
    journalDatabase,
    logger: deps.logger
  })
  const stopVisualsSweep =
    deps.nativeChatVisuals || deps.nativeChatSharedSkills
      ? scheduleNativeChatVisualsSweep({
          stateDirectory: deps.stateDirectory,
          listHeldSessionIds: () => (store.readOnly ? null : store.listHeldSessionIds()),
          logger: deps.logger,
          sweepSavedSessions: (listHeld) =>
            sweepPiDurableChatFolders(piDurableHome(deps.stateDirectory), listHeld),
          ...(deps.nativeChatSharedSkills
            ? {
                sweepSharedSkillBundles: (liveSessionIds: ReadonlySet<string>) =>
                  sweepSharedSkillBundles(deps.stateDirectory, liveSessionIds)
              }
            : {})
        })
      : undefined
  try {
    setStructuredAgentSessionHost(host)
  } catch (error) {
    detachRoster()
    mounted.stopAtRestCommands()
    throw error
  }
  const stopKeptOutputSweeps = startKeptOutputSweeps(journalDatabase, deps.logger)
  for (const listener of hostInstalledListeners) {
    try {
      listener()
    } catch (error) {
      host.deps.logger.warn('a host-installed listener threw', { scope: 'host-install', error })
    }
  }
  return {
    host,
    adapter,
    journalDatabase,
    waitForRecovery: lifecycle.drain,
    stopBackgroundWork: () => {
      detachRoster()
      mounted.stopAtRestCommands()
      stopVisualsSweep?.()
      stopKeptOutputSweeps()
      modelCatalog?.stop()
    }
  }
}
