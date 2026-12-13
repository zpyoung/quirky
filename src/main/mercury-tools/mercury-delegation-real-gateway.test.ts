// A native research assignment's delegation grant against the pinned, qualified Mercury owner and
// a deterministic loopback model. The owner must accept the bind that adds Mercury's own
// `delegate_task`, run the delegated child, and refuse the tool once the assignment is canceled.
// Only the no-secret CI job sets the gateway variable; elsewhere the suite skips.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { BotAssignments } from '../bots/bot-assignment-outcomes'
import { assignmentGrantContributor, MERCURY_DELEGATION_TOOL } from '../bots/bot-assignment-grant'
import { childAssignmentId } from '../bots/bot-assignment-rules'
import type { BotAssignmentRow } from '../bots/bot-assignment-store'
import { BotDatabase } from '../bots/bot-database'
import { BotDeliveryStore } from '../bots/bot-delivery-store'
import { BotStore } from '../bots/bot-store'
import { FakeMercuryModel } from '../mercury/__fixtures__/fake-mercury-model'
import type { MercuryChatBinder } from '../mercury/mercury-chat-contract'
import { emptyMercuryPolicyGrant, type MercuryToolGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import { startRealOwner, until, type RealOwnerHarness } from './__fixtures__/real-gateway-owner'

const PINNED = process.env.MERCURY_REAL_GATEWAY
const ON_MAC = process.platform === 'darwin'
const BOT = 'lead'
const botRef: MercuryProfileRef = {
  executionHostId: 'ci',
  quirkyProfileId: 'delegation',
  role: 'bot',
  botId: BOT
}

const bot: BotDefinition = {
  id: BOT,
  name: 'Lead',
  instructions: 'Fixture bot; the loopback model answers.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}

describe.skipIf(!PINNED || !ON_MAC)('native research delegation on the pinned owner', () => {
  const model = new FakeMercuryModel()
  const database = new BotDatabase(':memory:')
  const store = new BotStore(database)
  const assignments = new BotAssignments({
    database,
    bots: store,
    deliveries: new BotDeliveryStore(database)
  })
  const contributor = assignmentGrantContributor({
    chatBySession: (sessionId) => store.chatBySession(sessionId),
    rows: assignments.rows,
    lineage: (row) => assignments.lineage(row),
    now: Date.now
  })
  const bound = new Map<string, readonly MercuryToolGrant[]>()
  let harness: RealOwnerHarness | null = null

  // the bind the host plans for a bot chat with no MCP session: the empty grant plus contributions
  const binder: MercuryChatBinder = async (input) => {
    const tools = contributor(input.ref, input.chatKey)
    bound.set(input.chatKey, tools)
    return { grant: { ...emptyMercuryPolicyGrant('bot'), revision: 2, tools }, settle: () => {} }
  }

  function research(key: string): BotAssignmentRow {
    const root = `basg_root_${key}`
    assignments.open({
      assignmentId: root,
      botId: BOT,
      title: `Research ${key}`,
      workstreamId: null,
      parentAssignmentId: null,
      acceptance: [],
      budgetRef: 'usd-micros:1000000'
    })
    const child = assignments.delegate({ kind: 'bot', botId: BOT }, root, {
      assignmentId: childAssignmentId(root, key),
      botId: BOT,
      title: `Find reports ${key}`,
      kind: 'research',
      executor: { kind: 'native' },
      acceptance: []
    })
    store.saveChat({
      id: `bchat_${key}`,
      botId: BOT,
      kind: 'avatar',
      title: child.title,
      sessionId: `${key}-chat`,
      tabId: null,
      itemId: child.itemId,
      createdAt: 1,
      lastActiveAt: 1
    })
    return child
  }

  async function open(key: string): Promise<MercuryChat> {
    if (!harness) {
      throw new Error('the real owner did not start')
    }
    const client = await harness.service(binder).client(botRef)
    return client.chat(`${key}-chat`, { title: key, cwd: harness.workspace })
  }

  async function delegateOnce(chat: MercuryChat, scenario: string): Promise<void> {
    const before = chat.admissions().length
    model.scriptToolCall(scenario, MERCURY_DELEGATION_TOOL, {
      action: 'start',
      tasks: [{ goal: '[[mq:child]] Report what you found.' }]
    })
    await chat.submit(`[[mq:${scenario}]] Research it.`)
    await until(() => chat.admissions()[before]?.state === 'terminal', 'the research turn', 90_000)
  }

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.saveBot(bot)
    await model.listen()
    harness = await startRealOwner(PINNED ?? '', model)
    await harness.prepare(botRef)
  }, 180_000)

  afterAll(async () => {
    await harness?.close()
    await model.close()
    database.close()
    vi.restoreAllMocks()
  }, 60_000)

  it('binds delegate_task for open native research and runs the delegated child', async () => {
    research('open')
    const chat = await open('open')
    expect(chat.status.state).toBe('attached')
    expect(bound.get('open-chat')).toEqual([
      { name: MERCURY_DELEGATION_TOOL, source: 'delegation', required: true }
    ])
    await delegateOnce(chat, 'delegate-open')
    await until(() => model.forScenario('child').length > 0, 'the delegated child', 90_000)
  }, 240_000)

  it('binds no delegation once the assignment is canceled, and the owner refuses a forced call', async () => {
    const child = research('canceled')
    await assignments.cancelAssignment({ kind: 'owner' }, child.assignmentId, 'Enough')
    const children = model.forScenario('child').length
    const chat = await open('canceled')
    expect(chat.status.state).toBe('attached')
    expect(bound.get('canceled-chat')).toEqual([])
    await delegateOnce(chat, 'delegate-canceled')
    expect(model.forScenario('child')).toHaveLength(children)
  }, 240_000)
})
