import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { BotDatabase } from './bot-database'
import { botHomePath, ensureBotHome, type BotSoulMarker } from './bot-home'
import { BotRuntime } from './bot-runtime'
import { BotSoul } from './bot-soul'
import { BotStore } from './bot-store'

export const SOUL_MARKER_PREFIX = 'soul-written-hash:'

export type SoulWorld = {
  profileDirectory: string
  store: BotStore
  runtime: BotRuntime
  soul: BotSoul
  marker: BotSoulMarker
  logs: Record<string, unknown>[]
  soulPath(botId: string): string
  ensureHome(bot: BotDefinition): Promise<unknown>
}

export function testBot(overrides: Partial<BotDefinition> = {}): BotDefinition {
  return {
    id: 'bot_shepherd',
    name: 'Shepherd',
    instructions: 'idle 10 minutes, at most 3 nudges',
    channels: ['home', 'avatar', 'timers'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides
  }
}

/**
 * A bot runtime whose launcher runs the real home sync in a temp profile, so SOUL.md, its marker
 * and the runtime's update path behave as they do on a desktop host. No chat ever launches.
 */
export async function createSoulWorld(bots: BotDefinition[]): Promise<SoulWorld> {
  const profileDirectory = await mkdtemp(join(tmpdir(), 'quirky-bot-soul-'))
  const store = new BotStore(new BotDatabase(':memory:'))
  for (const bot of bots) {
    store.saveBot(bot)
  }
  const marker: BotSoulMarker = {
    get: (botId) => {
      const value = store.getSetting(`${SOUL_MARKER_PREFIX}${botId}`)
      return typeof value === 'string' ? value : null
    },
    set: (botId, hash) => store.setSetting(`${SOUL_MARKER_PREFIX}${botId}`, hash)
  }
  const folders: { id: string; folderPath: string }[] = []
  const homeRuntime = {
    listProjectGroups: () => [],
    createProjectGroup: async () => ({ id: 'group-bots' }),
    listFolderWorkspaces: () => folders,
    createFolderWorkspace: async (input: { folderPath: string }) => {
      const folder = { id: `folder-${folders.length + 1}`, folderPath: input.folderPath }
      folders.push(folder)
      return folder
    }
  }
  const ensureHome = (bot: BotDefinition) =>
    ensureBotHome(homeRuntime, profileDirectory, bot, marker)
  const logs: Record<string, unknown>[] = []
  const runtime = new BotRuntime({
    store,
    launcher: {
      ensureHome,
      mintSessionId: () => 'unused',
      launch: async () => {
        throw new Error('no chat launches in a soul test')
      },
      send: async () => false,
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null
    },
    avatar: {
      logUpdate: (botId, body) => logs.push({ botId, ...body }),
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false
  })
  const soul = new BotSoul({
    getBot: (botId) => store.getBot(botId),
    update: (botId, patch, record) => runtime.update(botId, patch, record),
    homePath: (botId) => botHomePath(profileDirectory, botId),
    marker,
    log: (botId, body) => logs.push({ botId, ...body })
  })
  return {
    profileDirectory,
    store,
    runtime,
    soul,
    marker,
    logs,
    soulPath: (botId) => join(botHomePath(profileDirectory, botId), 'SOUL.md'),
    ensureHome
  }
}
