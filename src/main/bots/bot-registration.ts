import { randomUUID } from 'node:crypto'
import { app, powerMonitor, shell } from 'electron'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-chat-permission-mode'
import { isQueuedAgentJournalSubmission } from '../../shared/agent-session-queued-submission'
import { agentSessionLeaseIsReleased } from '../../shared/agent-session-lease-adjudication'
import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import { isBotHomeFolderPath } from '../../shared/avatar/avatar-home-paths'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { launchHostChat, launchStructuredHostChat } from '../agent-launch/host-chat-launch'
import { createAvatarAuthority, avatarHoldFor } from '../avatar/avatar-authority'
import { approveBotWorker } from '../avatar/avatar-bot-worker-approval'
import { offerToAvatar } from '../avatar/avatar-offer'
import type { AvatarGate } from '../avatar/avatar-gate'
import { currentBotSession, runAsBotSession } from '../avatar/avatar-gate-bots'
import { botToolProfile, toolFreeProfile } from '../avatar/avatar-engine-launch'
import { mintAvatarOperationId } from '../avatar/avatar-host-turns'
import { createAvatarRpcPort } from '../avatar/avatar-rpc-dispatch'
import type { AvatarRpcPort } from '../avatar/avatar-rpc-port'
import { bindBotLaunch } from '../avatar/avatar-launch-binding'
import { setBotSessionIdentity } from '../avatar/avatar-session-identity'
import type { AvatarStores } from '../avatar/avatar-stores'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import { getNeedsYouLedger } from '../needs-you/needs-you-ledger'
import type { Store } from '../persistence'
import { sendAgentTurn } from '../runtime/orchestration/send-agent-turn'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { onStructuredAgentSessionHostInstalled } from '../runtime/structured-agent-session-runtime'
import { bindAvatarBotVerbs } from './bot-avatar-verbs-binding'
import { setHostsBots } from './bot-capability'
import { BotAsks } from './bot-asks'
import { BotDatabase } from './bot-database'
import { botOrphanInput } from './bot-orphan'
import {
  botHomePath,
  botSoulPath,
  ensureBotHome,
  type BotHome,
  type BotSoulMarker
} from './bot-home'
import { BotRuntime, type BotAvatarPort, type BotChatLauncher } from './bot-runtime'
import { BotScheduler } from './bot-scheduler'
import { BotSoul } from './bot-soul'
import { migrateTemplateBots } from './bot-template-migration'
import { createBotPRServices } from './pr/bot-pr-services'
import { BotStore } from './bot-store'
import { BotVerbRunner } from './bot-verb-runner'
import { bindBotServices } from './bot-services'
import { purgeBotChannelItemAsks, purgeBotChannelSession } from './bot-channel-session-purge'
import { BotChannelVault } from './bot-channel-vault'
import { BotLegacyChannelRecords } from './bot-legacy-channel-records'
import { pickBotChannelCredentialFile } from './bot-channel-credential-picker'
import { BotSlackService } from './channels/slack-service'
import { BotGmailService } from './channels/gmail-service'
import { BotReviewChannel } from './channels/review-channel'
import { botReviewRepository, currentBotReviewRepository } from './channels/review-repositories'
import { bindBotWorkerAsks } from './bot-worker-ask-binding'
import { BotWorkerAsks } from './bot-worker-asks'
import {
  botMercuryPort,
  startMercurySupervision
} from '../mercury-supervisor/mercury-supervisor-startup'

const BOT_WAKE_CALLER_KEY = 'bot-wake'
const BOT_RUNTIME_CALLER_KEY = 'bot-runtime'
// the structured host and Claude auth are wired after startup, as the avatar waits too
const BOTS_STARTUP_DELAY_MS = 12_000

function warn(message: string, fields?: Record<string, unknown>): void {
  console.warn(`[bots] ${message}`, fields ?? {})
}

async function installedHost(runtime: QuirkyRuntimeService) {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('The agent session host is not installed.')
  }
  return host
}

function textOfMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  if (Reflect.get(body, 'kind') !== 'message' || Reflect.get(body, 'role') !== 'assistant') {
    return null
  }
  const blocks = Reflect.get(body, 'blocks')
  if (!Array.isArray(blocks)) {
    return null
  }
  const text = blocks
    .flatMap((block: unknown) =>
      typeof block === 'object' &&
      block !== null &&
      Reflect.get(block, 'type') === 'text' &&
      typeof Reflect.get(block, 'text') === 'string'
        ? [String(Reflect.get(block, 'text'))]
        : []
    )
    .join('\n')
  return text.length > 0 ? text : null
}

const SOUL_MARKER_PREFIX = 'soul-written-hash:'

/** The hash of the SOUL.md text Quirky last wrote for each bot, kept in `bots.db`. */
function botSoulMarker(botStore: BotStore): BotSoulMarker {
  return {
    get: (botId) => {
      const value = botStore.getSetting(`${SOUL_MARKER_PREFIX}${botId}`)
      return typeof value === 'string' ? value : null
    },
    set: (botId, hash) => botStore.setSetting(`${SOUL_MARKER_PREFIX}${botId}`, hash)
  }
}

function createBotChatLauncher(
  runtime: QuirkyRuntimeService,
  store: Store,
  soulMarker: BotSoulMarker
): BotChatLauncher {
  const send: BotChatLauncher['send'] = async (sessionId, text, beforeRun) => {
    const host = await installedHost(runtime)
    const outcome = await sendAgentTurn({
      kind: 'structured-session',
      host,
      sessionId,
      callerKey: BOT_WAKE_CALLER_KEY,
      turn: {
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
        operationId: mintAvatarOperationId(Date.now()),
        expectedRuntimeFence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
        delivery: beforeRun ? 'now' : 'queue',
        ...(beforeRun ? { beforeRun } : {})
      }
    })
    return (
      outcome.kind !== 'refused' &&
      !(outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected')
    )
  }
  const launchClaudeBotChat = (args: {
    home: BotHome
    sessionId: string
    prompt: string
    model: string | null
    beforePrompt: (() => void) | undefined
  }) =>
    launchHostChat(runtime, {
      agent: 'claude',
      workspaceKey: args.home.workspaceKey,
      // The review seed must pass the same durable admission check as any review wake.
      prompt: args.beforePrompt ? '' : args.prompt,
      sessionId: args.sessionId,
      sessionOptions: {
        [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask',
        ...(args.model ? { model: args.model } : {})
      },
      role: 'bot'
    })
  return {
    ensureHome: (bot) =>
      ensureBotHome(runtime, store.getProfileStorageDirectory(), bot, soulMarker),
    mintSessionId: (agent = 'claude') => createStructuredAgentSessionId(agent, randomUUID),
    launch: async ({ home, sessionId, prompt, model, title, beforePrompt, agent = 'claude' }) => {
      const launched =
        agent === 'claude'
          ? await launchClaudeBotChat({ home, sessionId, prompt, model, beforePrompt })
          : await launchStructuredHostChat(runtime, {
              agent,
              workspaceKey: home.workspaceKey,
              sessionId,
              // a review seed is admitted through its fence below, never as the first message
              prompt: beforePrompt ? '' : prompt
            })
      if (beforePrompt && !(await send(sessionId, prompt, beforePrompt))) {
        throw new Error('The review prompt was not admitted.')
      }
      try {
        await getStructuredAgentSessionHost()?.deps.store.setConversationName(sessionId, title)
      } catch (error) {
        warn('could not name a bot chat', { sessionId, error: String(error) })
      }
      return launched
    },
    send,
    close: async (sessionId) => {
      await (await installedHost(runtime)).close(sessionId, 'evict')
    },
    retireIdle: async (sessionId, retire) => {
      const host = await installedHost(runtime)
      const record = host.deps.store.getRecord(sessionId)
      if (record !== null && !agentSessionLeaseIsReleased(record.lease)) {
        return
      }
      const journal = record === null ? null : await host.conversationJournal(sessionId)
      let refused = false
      try {
        await host.close(sessionId, 'evict', () => {
          const current = host.deps.store.getRecord(sessionId)
          const work = host.currentWork(sessionId)
          refused =
            (current !== null &&
              (record === null || !agentSessionLeaseIsReleased(current.lease))) ||
            work?.working() === true ||
            work?.hasActionablePrompt() === true ||
            journal?.submissions().some(isQueuedAgentJournalSubmission) === true ||
            !retire()
          return !refused
        })
      } catch (error) {
        if (!refused) {
          throw error
        }
      }
    },
    lastReply: async (sessionId) => {
      const host = await installedHost(runtime)
      const { page } = await host.history({ sessionId, direction: 'tail', limit: 40 }, 'own-agent')
      for (const item of page.items.toReversed()) {
        const text = textOfMessage(item.body)
        if (text !== null) {
          return text
        }
      }
      return null
    }
  }
}

const ENDED_LOOP_STATES: ReadonlySet<string> = new Set([
  'stopped',
  'completed',
  'done',
  'failed',
  'canceled'
])

/** The read that tells whether a target a bot created still exists and runs; any failure reads as gone. */
async function targetIsLive(rpc: AvatarRpcPort, target: AvatarTarget): Promise<boolean> {
  try {
    switch (target.kind) {
      case 'worktree':
        await rpc.call(target.hostId, 'worktree.show', { worktree: target.id })
        return true
      case 'loop': {
        const loop = await rpc.call(target.hostId, 'loops:get', { loopId: target.id })
        const state = typeof loop === 'object' && loop !== null ? Reflect.get(loop, 'state') : null
        return typeof state === 'string' && !ENDED_LOOP_STATES.has(state)
      }
      case 'watcher':
        await rpc.call(target.hostId, 'heimdall:detail', localWatcherTarget(target.id))
        return true
      case 'workstream': {
        const result = await rpc.call(target.hostId, 'workstream.get', { id: target.id })
        const workstream =
          typeof result === 'object' && result !== null ? Reflect.get(result, 'workstream') : null
        return (
          typeof workstream === 'object' &&
          workstream !== null &&
          Reflect.get(workstream, 'archivedAt') === null
        )
      }
      case 'automation':
        await rpc.call(target.hostId, 'automation.show', { id: target.id })
        return true
      case 'repo':
        return false
    }
  } catch {
    return false
  }
}

function createBotAvatarPort(
  avatarStores: AvatarStores,
  asks: () => BotAsks,
  rpc: AvatarRpcPort
): BotAvatarPort {
  return {
    logUpdate: (botId, body) => {
      avatarStores.log.append({ kind: 'bot-update', target: null, body: { bot: botId, ...body } })
    },
    raise: async (input) => {
      await asks().ask(input)
    },
    orphaned: ({ bot, target }) => {
      getNeedsYouLedger()?.record(botOrphanInput(bot, target))
    },
    // read as the deleted bot's Home chat; with none, the target is shown, since hiding it is worse
    isLive: (target, callerSessionId) =>
      callerSessionId === null
        ? Promise.resolve(true)
        : runAsBotSession(callerSessionId, () => targetIsLive(rpc, target)),
    cancelAsks: (itemIds) => {
      for (const itemId of itemIds) {
        asks().cancelForItem(itemId)
      }
    }
  }
}

/**
 * Builds the bot runtime on a desktop host: the store, the bots' gate on the avatar's rules and
 * floor, the scheduler and the asks. Headless `quirky serve` gets none, like the avatar.
 */
export function startBots(
  runtime: QuirkyRuntimeService,
  store: Store,
  options: { avatarStores: AvatarStores; userDataPath: string; isServeMode: boolean }
): BotRuntime | null {
  if (options.isServeMode) {
    return null
  }
  const botStore = new BotStore(new BotDatabase(() => store.getProfileStorageDirectory()))
  const soulMarker = botSoulMarker(botStore)
  let gate: AvatarGate | null = null
  let asks: BotAsks | null = null
  const requireAsks = (): BotAsks => {
    if (asks === null) {
      throw new Error('Bot asks are not ready.')
    }
    return asks
  }
  const liveRpc = createAvatarRpcPort({
    runtime,
    userDataPath: options.userDataPath,
    sessionId: () => currentBotSession()
  })
  // recomputed only when a bot is created or deleted, so the RPC boundary stays cheap
  let homeIds: string[] | null = null
  const vault = new BotChannelVault(botStore)
  const launcher = createBotChatLauncher(runtime, store, soulMarker)
  const botRuntime: BotRuntime = new BotRuntime({
    store: botStore,
    launcher,
    mercury: botMercuryPort(),
    avatar: createBotAvatarPort(options.avatarStores, requireAsks, liveRpc),
    onBotsChanged: () => {
      homeIds = null
    },
    channelIsCurrent: (botId, thread) =>
      thread.kind === 'slack' ? slack.isCurrent(botId, thread) : gmail.isCurrent(botId, thread),
    reviewRepositoryIsCurrent: (source) =>
      currentBotReviewRepository(store.getRepos(), source) !== undefined,
    purgeChannelSession: (sessionId) => purgeBotChannelSession(runtime, sessionId),
    purgeChannelItemAsks: (itemId) => purgeBotChannelItemAsks(runtime, itemId),
    removeBotChannels: async (botId) => {
      await gmail.removeBot(botId)
      await slack.removeBot(botId)
    },
    toolProfile: (sessionId) =>
      botToolProfile(sessionId, {
        invoke: (id, call) => {
          if (gate === null) {
            return Promise.reject(new Error('The bots gate is not ready.'))
          }
          return gate.invoke(id, call)
        }
      }),
    toolFreeProfile,
    isBotHomeLocation: (location) => {
      if (location.workspaceKind !== 'folder') {
        return false
      }
      const id = location.workspaceId.replace(/^folder:/, '')
      const folder = runtime.listFolderWorkspaces().find((entry) => entry.id === id)
      return folder !== undefined && isBotHomeFolderPath(folder.folderPath)
    },
    warn
  })
  const slack: BotSlackService = new BotSlackService(botRuntime, vault)
  const gmail: BotGmailService = new BotGmailService(botRuntime, vault, options.avatarStores.rules)
  const reviewChannel = new BotReviewChannel({
    runtime: botRuntime,
    repos: () => store.getRepos(),
    warn
  })
  const pollChannels = () => {
    void slack.tick()
    void gmail.tick()
    void reviewChannel.tick()
  }
  asks = new BotAsks(botRuntime, () => runtime.getAskServices().registry, warn)
  const soul = new BotSoul({
    getBot: (botId) => botStore.getBot(botId),
    update: (botId, patch, record) => botRuntime.update(botId, patch, record),
    homePath: (botId) => botHomePath(store.getProfileStorageDirectory(), botId),
    marker: soulMarker,
    log: (botId, body) => botRuntime.logUpdate(botId, body)
  })
  startMercurySupervision(store.getProfileStorageDirectory(), {
    store: botStore,
    soul,
    closeChat: (sessionId) => launcher.close(sessionId),
    log: (botId, body) => botRuntime.logUpdate(botId, body)
  })
  const prs = createBotPRServices(runtime, store, botRuntime, warn)
  const workerAsks = new BotWorkerAsks({
    bots: botRuntime,
    stores: options.avatarStores,
    rpc: liveRpc,
    approve: (args) => {
      if (gate === null) {
        return Promise.reject(new Error('The bots gate is not ready.'))
      }
      return approveBotWorker(gate, args)
    },
    publish: offerToAvatar,
    sourceStillWaiting: async (offer) => {
      const key = parseHoldKey(offer.holdKey)
      if (key?.kind === 'ask') {
        return runtime
          .getAskServices()
          .registry.listOpen()
          .some(({ askId }) => askId === key.askId)
      }
      if (key?.kind !== 'chat-prompt') {
        return false
      }
      const host = await installedHost(runtime)
      if (host.deps.store.getRecord(key.sessionId) === null) {
        return false
      }
      await host.conversationJournal(key.sessionId)
      return (
        host
          .currentWork(key.sessionId)
          ?.actionablePrompts()
          .some(
            ({ itemId, revision }) =>
              itemId === key.promptId && revision === offer.source.chatPrompt?.revision
          ) === true
      )
    }
  })
  const runner = new BotVerbRunner(
    botRuntime,
    asks,
    (botId, body) => botRuntime.logUpdate(botId, body),
    {
      slackReply: (role, text) => slack.reply(role, text),
      gmailDraft: (role, text) => gmail.draft(role, text),
      prepareGmailSend: (role, id) => gmail.prepareSend(role, id)
    },
    Date.now,
    workerAsks,
    prs.access
  )
  gate = createAvatarAuthority({
    runtime,
    stores: options.avatarStores,
    userDataPath: options.userDataPath,
    session: { currentSessionId: () => null, currentTurn: () => null },
    hold: avatarHoldFor(runtime).port,
    bots: runner.gatePort()
  }).gate
  bindBotWorkerAsks(workerAsks)
  bindAvatarBotVerbs(runner.avatarPort())
  const scheduler = new BotScheduler({ runtime: botRuntime, prSweep: prs.sweep, warn })
  bindBotLaunch(botRuntime.launchBinding())
  setBotSessionIdentity({
    active: () => botRuntime.hasGatedBotState(),
    isBotSession: (sessionId) => botRuntime.isBotSession(sessionId),
    homeWorkspaceIds: () =>
      (homeIds ??= runtime
        .listFolderWorkspaces()
        .flatMap((folder) =>
          isBotHomeFolderPath(folder.folderPath) ? [folder.id, `folder:${folder.id}`] : []
        ))
  })
  bindBotServices(runtime, {
    legacyChannelRecords: new BotLegacyChannelRecords(
      runtime,
      botRuntime,
      options.avatarStores.inbox
    ),
    runtime: botRuntime,
    scheduler,
    soul,
    soulPath: (botId) => botSoulPath(botHomePath(store.getProfileStorageDirectory(), botId)),
    slack,
    pickCredentials: pickBotChannelCredentialFile,
    gmail,
    reviewRepositories: () =>
      store.getRepos().flatMap((repo) => {
        const source = botReviewRepository(repo)
        return source === null ? [] : [source]
      }),
    updateReviewSource: (botId, selection, patch) =>
      reviewChannel.updateSource(botId, selection, patch),
    openGmailAuthorization: (url) => shell.openExternal(url)
  })
  setHostsBots(true)
  let stopCompletions: (() => void) | null = null
  const attach = (): void => {
    void installedHost(runtime)
      .then((host) => {
        stopCompletions?.()
        stopCompletions = host.subscribeTurnCompletions({
          id: BOT_RUNTIME_CALLER_KEY,
          emit: (event) => {
            if (event.type === 'completion') {
              botRuntime.onTurnCompleted(event.completion.sessionId)
            }
          }
        })
      })
      .catch((error: unknown) => warn('could not follow bot turns', { error: String(error) }))
  }
  onStructuredAgentSessionHostInstalled(attach)
  const timer = setTimeout(() => {
    attach()
    asks?.start()
    workerAsks.restore()
    void migrateTemplateBots({
      listBots: () => botStore.listBots(),
      getSetting: (key) => botStore.getSetting(key),
      setSetting: (key, value) => botStore.setSetting(key, value),
      ensureHome: (bot) => botRuntime.home(bot),
      update: (botId, patch, record) => botRuntime.update(botId, patch, record),
      soul,
      warn
    })
    prs.start()
    scheduler.start()
    slack.start()
    gmail.start()
    reviewChannel.start()
    powerMonitor.on('resume', pollChannels)
  }, BOTS_STARTUP_DELAY_MS)
  timer.unref()
  app.once('will-quit', () => {
    powerMonitor.off('resume', pollChannels)
    reviewChannel.dispose()
    gmail.dispose()
    slack.dispose()
    prs.dispose()
    clearTimeout(timer)
    scheduler.dispose()
    asks?.dispose()
    workerAsks.dispose()
    bindBotWorkerAsks(null)
    stopCompletions?.()
    bindBotLaunch(null)
    setBotSessionIdentity(null)
    setHostsBots(false)
    bindAvatarBotVerbs(null)
    bindBotServices(runtime, null)
  })
  return botRuntime
}
