import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, expect, it, vi } from 'vitest'
import { AvatarDatabase } from '../avatar/avatar-database'
import { resolveAvatarToolProfile } from '../avatar/avatar-launch-binding'
import { createAvatarStores } from '../avatar/avatar-stores'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { startBots } from './bot-registration'

const quit = vi.hoisted(() => {
  const handlers: (() => void)[] = []
  return { handlers }
})

vi.mock('electron', () => ({
  app: {
    once: (event: string, handler: () => void) => {
      if (event === 'will-quit') {
        quit.handlers.push(handler)
      }
    }
  },
  powerMonitor: { on: () => {}, off: () => {} }
}))

// the profile host opens a spending ledger and a relay that live until the process ends
vi.mock('../mercury-supervisor/mercury-supervisor-startup', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startMercurySupervision: () => {}
}))

const BOT_SESSION_ID = 'agent-session-0123456789abcdef0123456789abcdef'
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of [...quit.handlers.splice(0), ...cleanups.splice(0)]) {
    cleanup()
  }
})

/** A bot's running chat as startup binds it, with an MCP client in Claude's place. */
async function runningBotChat() {
  const profileDirectory = mkdtempSync(join(tmpdir(), 'bot-registration-'))
  cleanups.push(() => rmSync(profileDirectory, { recursive: true, force: true }))
  const askDb = new AskDb(':memory:')
  cleanups.unshift(() => askDb.close())
  const registry = new AskRegistry(askDb)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup subscribes to events, and a held bot_plugin_run reads the ask registry, nothing else.
  const runtime = {
    publicEvents: { subscribe: () => () => {} },
    getAskServices: () => ({ registry })
  } as unknown as QuirkyRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup and a home chat's calls read only the profile directory.
  const store = { getProfileStorageDirectory: () => profileDirectory } as unknown as Store
  const bots = startBots(runtime, store, {
    avatarStores: createAvatarStores(new AvatarDatabase(':memory:')),
    userDataPath: profileDirectory,
    isServeMode: false
  })
  if (bots === null) {
    throw new Error('A desktop host starts bots')
  }
  cleanups.unshift(() => bots.store.database.close())
  bots.store.saveBot({
    id: 'bot_shepherd',
    name: 'Shepherd',
    instructions: 'Track release chores.',
    channels: ['home'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  })
  bots.store.saveChat({
    id: 'bchat_home',
    botId: 'bot_shepherd',
    kind: 'home',
    title: 'Home',
    sessionId: BOT_SESSION_ID,
    tabId: null,
    createdAt: 1,
    lastActiveAt: 1
  })
  const server = resolveAvatarToolProfile({
    sessionId: BOT_SESSION_ID,
    location: { workspaceKind: 'folder', workspaceId: 'bot-home' }
  })?.mcpServers.quirky
  if (!server) {
    throw new Error('The bot chat has no quirky server')
  }
  const claude = new Client({ name: 'claude', version: '1.0.0' })
  const [claudeTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.instance.connect(serverTransport)
  await claude.connect(claudeTransport)
  return { claude, registry }
}

it("closes a bot's approval card when Stop cancels the call waiting on it", async () => {
  const { claude, registry } = await runningBotChat()
  const cardOpened = new Promise<string>((resolve) => {
    registry.onAskChanged((event) => resolve(event.askId))
  })
  const stop = new AbortController()
  const call = claude.callTool(
    {
      name: 'quirky',
      arguments: {
        verb: 'bot_plugin_run',
        args: {
          pluginKey: 'lab.notebook',
          generation: '84966870-f316-4cc3-8cc1-38dfb17c8246',
          projectKey: 'folder:b',
          version: 1,
          name: 'append',
          input: { text: 'a line' }
        }
      }
    },
    undefined,
    { signal: stop.signal }
  )
  const askId = await cardOpened

  stop.abort()
  await expect(call).rejects.toThrow()
  // the cancellation reaches the card through promise callbacks alone
  await new Promise((resolve) => setImmediate(resolve))

  expect(registry.listOpen()).toEqual([])
  expect(registry.answer(askId, { allow: { value: true, source: 'input' } }, [])).toEqual({
    committed: false
  })
})
