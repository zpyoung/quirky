import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import {
  DEFAULT_AVATAR_SETTINGS,
  type AvatarSettings,
  type InboxBatch
} from '../../shared/avatar/avatar-types'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-chat-permission-mode'
import {
  agentSessionLeaseAdmitsWriter,
  agentSessionLeaseIsReleased
} from '../../shared/agent-session-lease-adjudication'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import { isAgentSessionQuirkyStopCause } from '../../shared/agent-session-quirky-stop'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { isWorkspaceKey } from '../../shared/workspace-scope'
import {
  hostChatWorkspaceSelector,
  launchHostChat,
  resumeHostChat
} from '../agent-launch/host-chat-launch'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { Store } from '../persistence'
import { agentSessionRuntimeIncarnation } from '../runtime/agent-session-runtime-attribution'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { bindAvatarRuntime } from '../runtime/rpc/methods/avatar'
import { requireWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstreams'
import { onStructuredAgentSessionHostInstalled } from '../runtime/structured-agent-session-runtime'
import { createFleetEnvironmentTransport } from '../fork-heimdall/fleet-environment-transport'
import { setWorkstreamAvatarRuleSource } from '../fork-workstreams/workstream-avatar-rules'
import { avatarBotVerbs } from '../bots/bot-avatar-verbs-binding'
import { avatarHoldFor, createAvatarAuthority, onAvatarItemResolved } from './avatar-authority'
import { dismissAvatarNotification, dispatchAvatarBatchNotice } from './avatar-batch-notice'
import type { AvatarGate } from './avatar-gate'
import { getAvatarHold } from './avatar-hold'
import {
  avatarHomeWorkspaceIds,
  ensureAvatarHome,
  isAvatarHomeLocation,
  AVATAR_HOME_NAME
} from './avatar-home'
import { createAvatarPresenceRelease } from './avatar-hold-startup'
import { AvatarInbox } from './avatar-inbox'
import { createAvatarLiaisonMessenger } from './avatar-liaison-message'
import { createWorkstreamAvatarRuleSource } from './avatar-liaison-rules'
import { bindAvatarLaunch } from './avatar-launch-binding'
import { AvatarPass } from './avatar-pass'
import { AvatarPresence } from './avatar-presence'
import { AvatarRemoteInbox } from './avatar-remote-inbox'
import { createAvatarRpcPort } from './avatar-rpc-dispatch'
import { readRuntimeAvatarRules } from './avatar-rule-read'
import { AvatarRuntime } from './avatar-runtime'
import { setHostsAvatarRuntime } from './avatar-runtime-capability'
import type { AvatarLauncher, AvatarSessionHost } from './avatar-runtime-ports'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import { createAvatarSessionStateFile } from './avatar-session-state-file'
import type { AvatarStores } from './avatar-stores'
import { AvatarUserActions, bindAvatarUserActions } from './avatar-user-actions'

// the structured host and Claude auth are wired after this runs, as the workstream supervisor waits too
const AVATAR_STARTUP_DELAY_MS = 10_000

function requireGate(gate: AvatarGate | null): AvatarGate {
  if (!gate) {
    throw new Error('The avatar gate is not ready.')
  }
  return gate
}

function avatarSettings(store: Store): AvatarSettings {
  return store.getSettings().avatar ?? DEFAULT_AVATAR_SETTINGS
}

function workspaceKeyOf(value: string): WorkspaceKey {
  if (!isWorkspaceKey(value)) {
    throw new Error(`Not a workspace key: ${value}`)
  }
  return value
}

async function installedHost(runtime: QuirkyRuntimeService): Promise<AvatarSessionHost> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('The agent session host is not installed.')
  }
  return host
}

async function nameAvatarChat(sessionId: string): Promise<void> {
  try {
    await getStructuredAgentSessionHost()?.deps.store.setConversationName(
      sessionId,
      AVATAR_HOME_NAME
    )
  } catch (error) {
    console.warn('[avatar] could not name the chat', sessionId, error)
  }
}

function createAvatarLauncher(runtime: QuirkyRuntimeService, store: Store): AvatarLauncher {
  return {
    ensureHome: () => ensureAvatarHome(runtime, store.getProfileStorageDirectory()),
    mintSessionId: () => createStructuredAgentSessionId('claude', randomUUID),
    launch: async ({ home, sessionId, prompt, model }) => {
      const launched = await launchHostChat(runtime, {
        agent: 'claude',
        workspaceKey: home.workspaceKey,
        prompt,
        sessionId,
        sessionOptions: {
          [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask',
          ...(model ? { model } : {})
        },
        role: 'avatar',
        avatarHostBriefing: 'startup'
      })
      await nameAvatarChat(sessionId)
      return launched
    },
    resume: async ({ home, sessionId, providerSessionId, model }) => {
      await resumeHostChat(runtime, {
        agent: 'claude',
        workspaceKey: home.workspaceKey,
        sessionId,
        providerSessionId,
        model
      })
      await nameAvatarChat(sessionId)
    },
    providerConversationOf: (sessionId) => {
      const record = readAgentSessionRecordStore()?.getRecord(sessionId)
      const head = record ? agentSessionProviderHandleChainHead(record.providerHandleChain) : null
      return head?.handle.nativeId ?? null
    },
    sessionHealth: (sessionId, homeWorkspaceKey) => {
      const record = readAgentSessionRecordStore()?.getRecord(sessionId)
      if (
        record?.sessionId !== sessionId ||
        record.lease.sessionId !== sessionId ||
        record.provider !== 'claude' ||
        record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
        record.location.wslDistro !== null ||
        !isAvatarHomeLocation(homeWorkspaceKey, record.location)
      ) {
        return 'missing'
      }
      if (agentSessionLeaseAdmitsWriter(record.lease)) {
        return record.lease.ownerProcess?.runtime === agentSessionRuntimeIncarnation()
          ? 'alive'
          : 'unverified'
      }
      if (!agentSessionLeaseIsReleased(record.lease)) {
        return 'unverified'
      }
      const evidence = record.lease.deathEvidence
      return evidence && !evidence.hostClosed && !isAgentSessionQuirkyStopCause(evidence.runtimeEnd)
        ? 'crashed'
        : 'idle'
    },
    onDeath: async (listener) =>
      (await runtime.openAgentSessionRecordStore()).onDeathEvidence(listener),
    worktreeIdOf: async (homeWorkspaceKey) =>
      (
        await runtime.showTerminalWorkspaceLaunchScope(
          hostChatWorkspaceSelector(workspaceKeyOf(homeWorkspaceKey))
        )
      ).id
  }
}

type AvatarCollectionParts = {
  runtime: QuirkyRuntimeService
  inbox: AvatarInbox
  remoteInbox: AvatarRemoteInbox
  pass: AvatarPass
  userActions: AvatarUserActions
}

/**
 * What feeds the avatar while it is switched on: this host's hold, every paired host's mirror,
 * your actions on its targets, and batches a restart left `sending`. Off, only native fallbacks drain.
 */
function createAvatarCollection(parts: AvatarCollectionParts): { apply(enabled: boolean): void } {
  let stopLocalHold: (() => void) | null = null
  let enabled = false
  return {
    apply: (next) => {
      if (next && stopLocalHold === null) {
        stopLocalHold =
          getAvatarHold()?.onItem((item) => {
            parts.inbox.add(item)
            void parts.pass.dismissResolved()
          }) ?? null
      }
      if (next === enabled) {
        return
      }
      enabled = next
      if (next) {
        bindAvatarUserActions(parts.runtime, parts.userActions)
        parts.remoteInbox.start()
        void parts.pass.dismissResolved()
        void parts.pass
          .resumeSending()
          .catch((error: unknown) =>
            console.warn('[avatar] passed batches could not resume', error)
          )
        return
      }
      bindAvatarUserActions(parts.runtime, null)
      parts.remoteInbox.drainNativeFallbacks()
      parts.inbox.dispose()
      stopLocalHold?.()
      stopLocalHold = null
    }
  }
}

/**
 * Builds the avatar runtime on a desktop host and starts it when the `avatar` setting is on.
 * Headless `quirky serve` gets none: the avatar lives on the desktop. Inert while the setting is off.
 */
export function startAvatar(
  runtime: QuirkyRuntimeService,
  store: Store,
  options: { stores: AvatarStores; userDataPath: string; isServeMode: boolean }
): AvatarRuntime | null {
  const { stores, userDataPath, isServeMode } = options
  if (isServeMode) {
    return null
  }
  // the gate reads the runtime as its session, so the runtime reaches the gate through this binding
  let gate: AvatarGate | null = null
  const hold = avatarHoldFor(runtime).port
  const pass = new AvatarPass({
    stores,
    hold,
    notify: dispatchAvatarBatchNotice,
    dismiss: (notificationId) => dismissAvatarNotification(runtime, notificationId)
  })
  // the inbox reaches the runtime only once it exists; until then nothing can be woken
  let wake: (batch: InboxBatch) => boolean = () => false
  const inbox = new AvatarInbox({ stores, wake: (batch) => wake(batch) })
  const remoteInbox = new AvatarRemoteInbox({
    environments: createFleetEnvironmentTransport(() => userDataPath),
    stores,
    liveRules: () => stores.rules.listActive(),
    avatarHostId: () => runtime.getRuntimeId(),
    onHeld: (item) => inbox.add(item),
    onNativeFallback: (item) => getAvatarHold()?.notifyPairedNativeFallback(item),
    onChanged: () => {
      void pass.dismissResolved()
    }
  })
  const presence = new AvatarPresence({
    localHold: getAvatarHold,
    remote: remoteInbox,
    release: createAvatarPresenceRelease(runtime, userDataPath, getAvatarHold),
    avatarHostId: () => runtime.getRuntimeId()
  })
  const avatar = new AvatarRuntime({
    settings: () => avatarSettings(store),
    setEnabledSetting: (enabled) => {
      store.updateSettings(
        { avatar: { ...avatarSettings(store), enabled } },
        { notifyListeners: true }
      )
    },
    isDesktopHost: true,
    stores,
    visibleRules: async () => (await readRuntimeAvatarRules(runtime, stores.rules)).visible,
    stateFile: createAvatarSessionStateFile(() => store.getProfileStorageDirectory()),
    host: () => installedHost(runtime),
    launcher: createAvatarLauncher(runtime, store),
    gate: {
      invoke: (sessionId, call) => requireGate(gate).invoke(sessionId, call),
      endTurn: (turnId) => gate?.endTurn(turnId)
    },
    presence
  })
  wake = (batch) => avatar.wake(batch)
  gate = createAvatarAuthority({
    runtime,
    stores,
    userDataPath,
    session: avatar,
    hold,
    pass: (args) => pass.pass(args),
    botVerbs: avatarBotVerbs,
    messageLiaison: createAvatarLiaisonMessenger({
      workstream: (workstreamId) => requireWorkstreamService(runtime).get(workstreamId).workstream,
      host: () => installedHost(runtime),
      avatarSessionId: () => avatar.currentSessionId()
    })
  }).gate
  onAvatarItemResolved(runtime, () => {
    void pass.dismissResolved()
  })
  const userActions = new AvatarUserActions({
    stores,
    rpc: createAvatarRpcPort({ runtime, userDataPath, sessionId: () => avatar.currentSessionId() }),
    currentTurnId: () => avatar.currentTurn()?.turnId ?? null,
    steer: (entries) => avatar.steerUserActions(entries),
    queue: (entry) => inbox.addUserAction(entry)
  })
  const collection = createAvatarCollection({
    runtime,
    inbox,
    remoteInbox,
    pass,
    userActions
  })
  bindAvatarLaunch(avatar.launchBinding())
  bindAvatarRuntime(runtime, avatar)
  setAvatarSessionIdProvider({
    currentSessionId: () => avatar.currentSessionId(),
    protectsSession: (sessionId) => avatar.protectsSession(sessionId),
    hasProtection: () => avatar.hasSessionProtection(),
    isInAvatarHome: (sessionId) => {
      const record = readAgentSessionRecordStore()?.getRecord(sessionId)
      return record ? isAvatarHomeLocation(avatar.state().homeWorkspaceKey, record.location) : false
    },
    homeWorkspaceIds: () => avatarHomeWorkspaceIds(avatar.state().homeWorkspaceKey)
  })
  setHostsAvatarRuntime(true)
  setWorkstreamAvatarRuleSource(
    createWorkstreamAvatarRuleSource({
      activeRules: () => stores.rules.listActive(),
      listProjects: () => runtime.listProjects()
    })
  )
  store.onSettingsChanged((updates) => {
    if (updates.avatar !== undefined) {
      collection.apply(avatarSettings(store).enabled)
      void avatar
        .reconcile()
        .catch((error: unknown) =>
          console.warn('[avatar] could not apply the avatar setting', error)
        )
    }
  })
  onStructuredAgentSessionHostInstalled(() => avatar.hostInstalled())
  app.once('will-quit', () => {
    setAvatarSessionIdProvider(null)
    bindAvatarLaunch(null)
    setHostsAvatarRuntime(false)
    setWorkstreamAvatarRuleSource(null)
    collection.apply(false)
    remoteInbox.stop()
    presence.dispose()
    userActions.dispose()
    avatar.dispose()
  })
  if (avatarSettings(store).enabled) {
    const timer = setTimeout(() => {
      collection.apply(avatarSettings(store).enabled)
      void avatar.start().catch((error: unknown) => console.warn('[avatar] could not start', error))
    }, AVATAR_STARTUP_DELAY_MS)
    timer.unref()
  } else {
    remoteInbox.drainNativeFallbacks()
  }
  return avatar
}
