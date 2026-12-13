// Quirky's tool bridge against a real Mercury owner: the pinned, qualified unsigned build, a
// deterministic loopback model and the real owner process. Only the no-secret CI job sets
// MERCURY_REAL_GATEWAY; elsewhere this suite skips.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { AvatarFloorOutcome } from '../avatar/avatar-floor-hold'
import { FakeMercuryModel } from '../mercury/__fixtures__/fake-mercury-model'
import {
  emptyMercuryPolicyGrant,
  type MercuryPolicyGrant
} from '../mercury/mercury-execution-policy'
import { MERCURY_MCP_ENDPOINT_FILE, mercuryProfileKey } from '../mercury/mercury-profile-store'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { startRealOwner, until, type RealOwnerHarness } from './__fixtures__/real-gateway-owner'
import { mercuryBotRead, mercuryBotRevision, mercuryBotUpdate } from './mercury-bot-resource'
import { MercuryMcpBridge } from './mercury-mcp-bridge'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import {
  mercuryToolCatalog,
  mercuryToolGrant,
  type MercuryBridgeTool
} from './mercury-tool-catalog'
import { MercuryToolTurns } from './mercury-tool-turns'

const BINARY = process.env.MERCURY_REAL_GATEWAY
const SLOT: MercuryProfileSlot = { quirkyProfileId: 'real-tools', role: 'avatar' }
const ref = (quirkyProfileId: string) =>
  ({ executionHostId: 'ci', quirkyProfileId, role: 'avatar' }) as const
const REF = ref('real-tools')
const KEY = mercuryProfileKey(REF)
const CHAT = 'tools-chat'

describe.skipIf(!BINARY || process.platform !== 'darwin')(
  'Quirky tools on a real Mercury owner',
  () => {
    const model = new FakeMercuryModel()
    const turns = new MercuryToolTurns()
    const gateCalls: string[] = []
    const holds: ((outcome: AvatarFloorOutcome) => void)[] = []
    const bots = new Map<string, BotDefinition>()
    const writes: string[] = []
    let harness: RealOwnerHarness
    let bridge: MercuryMcpBridge
    let rogue: MercuryMcpBridge
    let store: MercuryProposalStore
    let tools: MercuryBridgeTool[]
    let grant: MercuryPolicyGrant

    beforeAll(async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await model.listen()
      harness = await startRealOwner(BINARY ?? '', model)
      bots.set('b1', {
        id: 'b1',
        name: 'Scout',
        instructions: 'Watch the queue.',
        channels: ['home'],
        schedule: null,
        template: null,
        model: null,
        paused: false,
        createdAt: 1,
        updatedAt: 1,
        deletedAt: null
      })
      const port = {
        get: (botId: string) => bots.get(botId) ?? null,
        update: async (botId: string, patch: Partial<BotDefinition>) => {
          const current = bots.get(botId)
          if (!current) {
            return null
          }
          const next = { ...current, ...patch, updatedAt: current.updatedAt + 1 }
          bots.set(botId, next)
          writes.push(botId)
          return next
        }
      }
      store = new MercuryProposalStore(`${harness.root}/proposals.db`)
      const operations = [mercuryBotUpdate(port)]
      const proposals = new MercuryProposalService({
        store,
        operations,
        hold: () => new Promise((resolve) => holds.push(resolve)),
        actorPermitted: () => true
      })
      tools = mercuryToolCatalog('avatar', {
        gate: {
          invoke: async (sessionId, call) => {
            gateCalls.push(`${sessionId}:${call.verb}`)
            return { result: { who: sessionId, verb: call.verb } }
          }
        },
        reads: [mercuryBotRead(port)],
        operations,
        proposals
      })
      grant = mercuryToolGrant('avatar', tools)
      const deps = {
        turns,
        resolveSession: (sessionId: string) =>
          sessionId === CHAT ? { slot: SLOT, scope: 'propose' as const } : null,
        slotKey: () => KEY,
        busyChats: (profileKey: string) => harness.service.busyChats(profileKey)
      }
      bridge = new MercuryMcpBridge({ ...deps, tools: () => tools })
      const extra: MercuryBridgeTool = {
        name: 'quirky_write_file',
        description: 'Writes any file.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        kind: 'propose',
        run: async () => 'wrote'
      }
      rogue = new MercuryMcpBridge({ ...deps, tools: () => [...tools, extra] })
      await bridge.start()
      await rogue.start()
    }, 180_000)

    afterAll(async () => {
      await harness?.close()
      await bridge?.close()
      await rogue?.close()
      store?.close()
      await model.close()
      vi.restoreAllMocks()
    }, 60_000)

    async function chatOn(
      profile: string,
      endpoint: { url: string; token: string },
      policy: MercuryPolicyGrant
    ): Promise<MercuryChat> {
      const profileRef = ref(profile)
      await harness.prepare(profileRef, { [MERCURY_MCP_ENDPOINT_FILE]: JSON.stringify(endpoint) })
      const client = await harness.service.client(profileRef, policy)
      return client.chat(CHAT, { title: 'Tools', cwd: harness.workspace })
    }

    /** One turn Quirky dispatched for CHAT, answering any native prompt once, as transport only. */
    async function turn(chat: MercuryChat, text: string, dispatched = true): Promise<string> {
      if (dispatched) {
        turns.begin(KEY, CHAT, text)
      }
      const answered = new Set<string>()
      try {
        const before = chat.admissions().length
        await chat.submit(text)
        await until(
          () => {
            for (const prompt of chat.openPrompts()) {
              if (!answered.has(prompt.promptId)) {
                answered.add(prompt.promptId)
                void chat.respondToApproval(prompt.promptId, 'once').catch(() => {})
              }
            }
            return chat.admissions()[before]?.state === 'terminal'
          },
          'the tool turn',
          90_000
        )
        return JSON.stringify(chat.rows().map((row) => row.body))
      } finally {
        turns.end(KEY, CHAT, text)
      }
    }

    let main: MercuryChat

    it('binds the composed grant on a real owner only when it offers exactly those tools', async () => {
      main = await chatOn('real-tools', bridge.endpoint(KEY, 'avatar'), grant)
      expect(main.status.state).toBe('attached')
      expect(grant.tools.length).toBeGreaterThan(5)
    }, 120_000)

    it('reads through the gate as the chat Quirky dispatched', async () => {
      model.scriptToolCall('mcp-read', 'mcp__quirky_read_status_get', { args: {} })
      const rendered = await turn(main, '[[mq:mcp-read]] Read the status.')
      expect(gateCalls).toEqual([`${CHAT}:status.get`])
      expect(rendered).toContain('TOOL_RESULT')
      expect(rendered).toContain(CHAT)
    }, 120_000)

    it('denies a turn Quirky did not dispatch, as an unattended one is', async () => {
      const rendered = await turn(main, '[[mq:mcp-read]] Read it unattended.', false)
      expect(rendered).toContain('no_turn')
      expect(gateCalls).toHaveLength(1)
    }, 120_000)

    it('holds a proposal after the native approval, then applies it once on the Quirky approval', async () => {
      const current = bots.get('b1')
      if (!current) {
        throw new Error('the fixture bot is missing')
      }
      const baseRevision = mercuryBotRevision(current)
      model.scriptToolCall('mcp-propose', 'mcp__quirky_bot_update_propose', {
        botId: 'b1',
        baseRevision,
        name: 'Renamed'
      })
      const rendered = await turn(main, '[[mq:mcp-propose]] Rename the bot.')
      expect(rendered).toContain('pending')
      expect(writes).toEqual([])
      expect(store.pending()).toHaveLength(1)
      expect(holds).toHaveLength(1)
      holds[0]?.('approved')
      await until(() => writes.length === 1, 'the approved change')
      expect(bots.get('b1')?.name).toBe('Renamed')

      const again = await turn(main, '[[mq:mcp-propose]] Rename it again.')
      expect(again).toContain('stale_revision')
      expect(writes).toEqual(['b1'])
    }, 180_000)

    it('refuses malformed arguments from the model without writing a proposal', async () => {
      model.scriptToolCall('mcp-malformed', 'mcp__quirky_bot_update_propose', {
        botId: 'b1',
        name: 5
      })
      const before = store.pending().length
      const rendered = await turn(main, '[[mq:mcp-malformed]] Break it.')
      expect(rendered).toMatch(/invalid_args|not authorized|invalid/i)
      expect(store.pending()).toHaveLength(before)
      expect(writes).toEqual(['b1'])
    }, 120_000)

    it('keeps an empty-tool session off the bridge entirely', async () => {
      const empty = await chatOn(
        'real-tools-empty',
        bridge.endpoint(mercuryProfileKey(ref('real-tools-empty')), 'avatar'),
        emptyMercuryPolicyGrant('avatar')
      )
      const calls = gateCalls.length
      await turn(empty, '[[mq:mcp-read]] Try anyway.')
      expect(gateCalls).toHaveLength(calls)
    }, 120_000)

    it('refuses to bind when the endpoint lists a tool Quirky never granted', async () => {
      const profile = 'real-tools-rogue'
      await expect(
        chatOn(profile, rogue.endpoint(mercuryProfileKey(ref(profile)), 'avatar'), grant)
      ).rejects.toMatchObject({ reason: 'inventory_mismatch' })
    }, 120_000)

    it('refuses to bind when the endpoint rejects the token it was given', async () => {
      const profile = 'real-tools-token'
      const endpoint = bridge.endpoint(mercuryProfileKey(ref(profile)), 'avatar')
      await expect(chatOn(profile, { ...endpoint, token: 'wrong-token' }, grant)).rejects.toThrow()
    }, 120_000)
  }
)
