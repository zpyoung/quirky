import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-chat-permission-mode'
import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { isBotHomeFolderPath } from '../../shared/avatar/avatar-home-paths'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { launchHostChat } from '../agent-launch/host-chat-launch'
import { createAvatarAuthority, avatarHoldFor } from '../avatar/avatar-authority'
import type { AvatarGate } from '../avatar/avatar-gate'
import { botToolProfile, toolFreeProfile } from '../avatar/avatar-engine-launch'
import { mintAvatarOperationId } from '../avatar/avatar-host-turns'
import { bindBotLaunch } from '../avatar/avatar-launch-binding'
import { setBotSessionIdentity } from '../avatar/avatar-session-identity'
import type { AvatarStores } from '../avatar/avatar-stores'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import { getNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { describeItemOrigin } from '../needs-you/sources/item-origin'
import type { Store } from '../persistence'
import { sendAgentTurn } from '../runtime/orchestration/send-agent-turn'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { onStructuredAgentSessionHostInstalled } from '../runtime/structured-agent-session-runtime'
import { bindAvatarBotVerbs } from './bot-avatar-verbs-binding'
import { setHostsBots } from './bot-capability'
import { BotAsks } from './bot-asks'
import { BotDatabase } from './bot-database'
import { ensureBotHome } from './bot-home'
import { BotRuntime, type BotAvatarPort, type BotChatLauncher } from './bot-runtime'
import { BotScheduler } from './bot-scheduler'
import { BotStore } from './bot-store'
import { BotVerbRunner } from './bot-verb-runner'
import { bindBotServices } from './bot-services'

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

function createBotChatLauncher(runtime: QuirkyRuntimeService, store: Store): BotChatLauncher {
  return {
    ensureHome: (bot) => ensureBotHome(runtime, store.getProfileStorageDirectory(), bot),
    mintSessionId: () => createStructuredAgentSessionId('claude', randomUUID),
    launch: async ({ home, sessionId, prompt, model, title }) => {
      const launched = await launchHostChat(runtime, {
        agent: 'claude',
        workspaceKey: home.workspaceKey,
        prompt,
        sessionId,
        sessionOptions: {
          [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask',
          ...(model ? { model } : {})
        },
        role: 'bot'
      })
      try {
        await getStructuredAgentSessionHost()?.deps.store.setConversationName(sessionId, title)
      } catch (error) {
        warn('could not name a bot chat', { sessionId, error: String(error) })
      }
      return launched
    },
    send: async (sessionId, text) => {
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
          delivery: 'queue'
        }
      })
      return (
        outcome.kind !== 'refused' &&
        !(outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected')
      )
    },
    close: async (sessionId) => {
      await (await installedHost(runtime)).close(sessionId, 'evict')
    },
    lastReply: async (sessionId) => {
      const host = await installedHost(runtime)
      const { page } = await host.history({ sessionId, direction: 'tail', limit: 40 }, 'own-agent')
      for (const item of [...page.items].reverse()) {
        const text = textOfMessage(item.body)
        if (text !== null) {
          return text
        }
      }
      return null
    }
  }
}

function createBotAvatarPort(avatarStores: AvatarStores, asks: () => BotAsks): BotAvatarPort {
  return {
    logUpdate: (botId, body) => {
      avatarStores.log.append({ kind: 'bot-update', target: null, body: { bot: botId, ...body } })
    },
    raise: async (input) => {
      await asks().ask(input)
    },
    orphaned: ({ bot, targetKind, targetId }) => {
      const text = `${bot.name} was deleted, and the ${targetKind} it started (${targetId}) is still running. Stop it if you don't need it.`
      getNeedsYouLedger()?.record({
        kind: 'failed',
        source: {
          kind: 'bot',
          id: bot.id,
          ...(targetKind === 'worktree' ? { worktreeId: targetId } : {})
        },
        originalText: text,
        floor: null,
        blocked: false,
        informational: true,
        // no hold-key kind exists for a bot's worker; this key only dedupes the informational row
        holdKey: holdKeyOf({
          kind: 'automation',
          runId: `bot-orphan:${bot.id}:${targetKind}:${targetId}`
        }),
        directNotice: null,
        origin: describeItemOrigin({
          worktreeId: targetKind === 'worktree' ? targetId : null,
          agentLabel: bot.name
        }),
        title: `${bot.name} left a ${targetKind} running`
      })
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
  let gate: AvatarGate | null = null
  let asks: BotAsks | null = null
  const requireAsks = (): BotAsks => {
    if (asks === null) {
      throw new Error('Bot asks are not ready.')
    }
    return asks
  }
  const botRuntime = new BotRuntime({
    store: botStore,
    launcher: createBotChatLauncher(runtime, store),
    avatar: createBotAvatarPort(options.avatarStores, requireAsks),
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
  asks = new BotAsks(botRuntime, () => runtime.getAskServices().registry, warn)
  const runner = new BotVerbRunner(botRuntime, asks, (botId, body) =>
    botRuntime.logUpdate(botId, body)
  )
  gate = createAvatarAuthority({
    runtime,
    stores: options.avatarStores,
    userDataPath: options.userDataPath,
    session: { currentSessionId: () => null, currentTurn: () => null },
    hold: avatarHoldFor(runtime).port,
    bots: runner.gatePort()
  }).gate
  bindAvatarBotVerbs(runner.avatarPort())
  const scheduler = new BotScheduler({ runtime: botRuntime, warn })
  bindBotLaunch(botRuntime.launchBinding())
  setBotSessionIdentity({
    isBotSession: (sessionId) => botRuntime.isBotSession(sessionId),
    homeWorkspaceIds: () =>
      runtime
        .listFolderWorkspaces()
        .filter((folder) => isBotHomeFolderPath(folder.folderPath))
        .flatMap((folder) => [folder.id, `folder:${folder.id}`])
  })
  bindBotServices(runtime, { runtime: botRuntime, scheduler })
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
    scheduler.start()
    for (const bot of botStore.listBots()) {
      void botRuntime.flushQueue(bot.id)
    }
  }, BOTS_STARTUP_DELAY_MS)
  timer.unref()
  app.once('will-quit', () => {
    clearTimeout(timer)
    scheduler.dispose()
    asks?.dispose()
    stopCompletions?.()
    bindBotLaunch(null)
    setBotSessionIdentity(null)
    setHostsBots(false)
    bindAvatarBotVerbs(null)
    bindBotServices(runtime, null)
  })
  return botRuntime
}
