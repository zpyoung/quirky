import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import {
  DEFAULT_AVATAR_SETTINGS,
  type AvatarSettings,
  type InboxBatch
} from '../../shared/avatar/avatar-types'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-chat-permission-mode'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import { isAgentSessionQuirkyStopCause } from '../../shared/agent-session-quirky-stop'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { isWorkspaceKey } from '../../shared/workspace-scope'
import {
  hostChatWorkspaceSelector,
  launchHostChat,
  launchStructuredHostChat,
  resumeHostChat
} from '../agent-launch/host-chat-launch'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { Store } from '../persistence'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { bindAvatarRuntime } from '../runtime/rpc/methods/avatar'
import { requireWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstreams'
import { onStructuredAgentSessionHostInstalled } from '../runtime/structured-agent-session-runtime'
import { createFleetEnvironmentTransport } from '../fork-heimdall/fleet-environment-transport'
import { setWorkstreamAvatarRuleSource } from '../fork-workstreams/workstream-avatar-rules'
import { avatarBotVerbs } from '../bots/bot-avatar-verbs-binding'
import {
  avatarMercuryPort,
  bindAvatarMercurySupervision
} from '../mercury-supervisor/mercury-supervisor-startup'
import {
  bindMercuryAvatarTools,
  bindMercuryProposalHolds
} from '../mercury-tools/mercury-tool-host'
import { avatarHoldFor, createAvatarAuthority, onAvatarItemResolved } from './avatar-authority'
import { dismissAvatarNotification, dispatchAvatarBatchNotice } from './avatar-batch-notice'
import { bindAvatarEnabledSetting } from './avatar-enabled-setting'
import { holdForYou } from './avatar-floor-hold'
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
import { sendMercuryAvatarSeed } from './avatar-mercury-seed'
import { createAvatarLiaisonMessenger } from './avatar-liaison-message'
import { createWorkstreamAvatarRuleSource } from './avatar-liaison-rules'
import { bindAvatarLaunch } from './avatar-launch-binding'
import { AvatarPass } from './avatar-pass'
import { AvatarPresence } from './avatar-presence'
import { AvatarRemoteInbox } from './avatar-remote-inbox'
import { readRuntimeAvatarRules } from './avatar-rule-read'
import { AvatarRuntime } from './avatar-runtime'
import { setHostsAvatarRuntime } from './avatar-runtime-capability'
import type { AvatarLauncher, AvatarSessionHost } from './avatar-runtime-ports'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import { createAvatarSessionStateFile } from './avatar-session-state-file'
import type { AvatarStores } from './avatar-stores'
import { AvatarUserActions, bindAvatarUserActions } from './avatar-user-actions'
import {
  bindMercuryAutomationTools,
  bindMercurySettingsTools
} from '../mercury-tools/mercury-editing-resources'
import { SettingsUpdate } from '../../shared/rpc-contract/client-settings-params'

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
    mintSessionId: (agent) => createStructuredAgentSessionId(agent, randomUUID),
    launch: async ({ home, sessionId, prompt, model, agent, origin }) => {
      if (agent !== 'claude') {
        // the seed goes out below under an id Quirky marked with who it is from
        const started = await launchStructuredHostChat(runtime, {
          agent,
          workspaceKey: home.workspaceKey,
          sessionId,
          prompt: ''
        })
        await nameAvatarChat(sessionId)
        await sendMercuryAvatarSeed(runtime, sessionId, prompt, origin)
        return started
      }
      const launched = await launchHostChat(runtime, {
        agent: 'claude',
        workspaceKey: home.workspaceKey,
        prompt,
        sessionId,
        sessionOptions: {
          [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask',
          ...(model ? { model } : {})
        },
        role: 'avatar'
      })
      await nameAvatarChat(sessionId)
      return launched
    },
    resume: async ({ home, sessionId, providerSessionId, model, agent }) => {
      await resumeHostChat(runtime, {
        agent,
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
    sessionHealth: (sessionId) => {
      const record = readAgentSessionRecordStore()?.getRecord(sessionId)
      if (!record) {
        return 'missing'
      }
      const evidence = record.lease.deathEvidence
      // a host close leaves the chat idle and resumable; a Quirky quit ends it with the app
      return evidence && !evidence.hostClosed && !isAgentSessionQuirkyStopCause(evidence.runtimeEnd)
        ? 'crashed'
        : 'alive'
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
 * your actions on its targets, and batches a restart left `sending`. Off, none of it runs.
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
            parts.pass.dismissResolved()
          }) ?? null
      }
      if (next === enabled) {
        return
      }
      enabled = next
      if (next) {
        bindAvatarUserActions(parts.runtime, parts.userActions)
        parts.remoteInbox.start()
        void parts.pass
          .resumeSending()
          .catch((error: unknown) =>
            console.warn('[avatar] passed batches could not resume', error)
          )
        return
      }
      bindAvatarUserActions(parts.runtime, null)
      parts.remoteInbox.stop()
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
    avatarHostId: () => runtime.getRuntimeId(),
    onHeld: (item) => inbox.add(item),
    onChanged: () => pass.dismissResolved()
  })
  const presence = new AvatarPresence({
    localHold: getAvatarHold,
    remote: remoteInbox,
    release: createAvatarPresenceRelease(runtime, userDataPath, getAvatarHold),
    avatarHostId: () => runtime.getRuntimeId()
  })
  let writeEnabled: ((enabled: boolean) => void) | null = null
  const avatar = new AvatarRuntime({
    settings: () => avatarSettings(store),
    setEnabledSetting: (enabled) => {
      if (!writeEnabled) {
        throw new Error('The avatar setting is not ready yet.')
      }
      writeEnabled(enabled)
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
    presence,
    mercury: avatarMercuryPort()
  })
  bindAvatarMercurySupervision({
    switchEngineWhenIdle: (write, stopRunning) => avatar.switchEngineWhenIdle(write, stopRunning),
    currentSessionId: () => avatar.currentSessionId(),
    isLiveSession: (sessionId) => avatar.isLiveSession(sessionId)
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
  bindMercuryAvatarTools({ invoke: (sessionId, call) => requireGate(gate).invoke(sessionId, call) })
  bindMercurySettingsTools({
    get: () => Object.fromEntries(Object.entries(runtime.getClientSettings())),
    update: (patch) => runtime.updateClientSettings(SettingsUpdate.parse(patch))
  })
  bindMercuryAutomationTools({
    list: () => runtime.listAutomationsForScope({}).automations,
    create: (input) => runtime.createAutomation(input),
    update: (id, updates) => runtime.updateAutomation(id, updates),
    remove: async (id) => {
      await runtime.deleteAutomation(id)
    }
  })
  bindMercuryProposalHolds((input, signal) =>
    holdForYou(runtime.getAskServices().registry, input, signal)
  )
  onAvatarItemResolved(runtime, () => pass.dismissResolved())
  const userActions = new AvatarUserActions({
    stores,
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
    isAvatarSession: (sessionId) => {
      if (avatar.isAvatarSession(sessionId)) {
        return true
      }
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
  writeEnabled = bindAvatarEnabledSetting(store, {
    applied: (enabled) => collection.apply(enabled),
    reconcile: () => {
      void avatar
        .reconcile()
        .catch((error: unknown) =>
          console.warn('[avatar] could not apply the avatar setting', error)
        )
    }
  }).write
  onStructuredAgentSessionHostInstalled(() => avatar.hostInstalled())
  app.once('will-quit', () => {
    setAvatarSessionIdProvider(null)
    setHostsAvatarRuntime(false)
    setWorkstreamAvatarRuleSource(null)
    collection.apply(false)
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
  }
  return avatar
}
