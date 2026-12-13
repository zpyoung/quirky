// A native research assignment's delegation grant against the combined Mercury build CI names in
// MERCURY_REAL_GATEWAY_PIN, run through the runtime manager, and a deterministic loopback model. The owner must accept the bind that adds Mercury's own
// `delegate_task`, run the delegated child, and refuse the tool once the assignment is canceled,
// also on a chat that stays attached through the cancel. A cancel that lands while a delegated
// child is mid-call must stop it before its next step, and accept nothing it reports after.
// Only the no-secret CI job sets the gateway variable; elsewhere the suite skips.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { BotAssignments } from '../bots/bot-assignment-outcomes'
import {
  assignmentDelegationRevoker,
  assignmentGrantContributor,
  MERCURY_DELEGATION_TOOL
} from '../bots/bot-assignment-grant'
import { childAssignmentId } from '../bots/bot-assignment-rules'
import type { BotAssignmentRow } from '../bots/bot-assignment-store'
import { BotDatabase } from '../bots/bot-database'
import { BotDeliveryStore } from '../bots/bot-delivery-store'
import { BotStore } from '../bots/bot-store'
import { FakeMercuryModel } from '../mercury/__fixtures__/fake-mercury-model'
import { PIN } from '../mercury/__fixtures__/mercury-real-gateway-inputs'
import type { MercuryChatBinder, MercuryLive } from '../mercury/mercury-chat-contract'
import {
  emptyMercuryPolicyGrant,
  readMercuryPolicyReport,
  type MercuryToolGrant
} from '../mercury/mercury-execution-policy'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import type { MercurySessionService } from '../mercury/mercury-session-service'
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
  // the service the newest chat opened on; a cancel revokes there, as the host's one service does
  let opened: MercurySessionService | null = null
  const assignments = new BotAssignments({
    database,
    bots: store,
    deliveries: new BotDeliveryStore(database),
    revokeDelegation: assignmentDelegationRevoker({
      listChats: (botId) => store.listChats(botId),
      revoke: async (chatKeys, reason) => {
        await Promise.all(chatKeys.map((chatKey) => opened?.revokeChatGrants(chatKey, reason)))
      },
      stopTurns: async (chatKeys) => {
        const stops = await Promise.all(
          chatKeys.map(async (chatKey) => ({
            chatKey,
            stop: (await opened?.stopChatTurns(chatKey, 30_000)) ?? 'idle'
          }))
        )
        return stops.flatMap(({ chatKey, stop }) => (stop === 'unknown' ? [chatKey] : []))
      }
    })
  })
  const contributor = assignmentGrantContributor({
    chatBySession: (sessionId) => store.chatBySession(sessionId),
    rows: assignments.rows,
    lineage: (row) => assignments.lineage(row),
    now: Date.now
  })
  const bound = new Map<string, readonly MercuryToolGrant[]>()
  const binds = new Map<string, { live: MercuryLive; sessionId: string; revision: number }[]>()
  let nextRevision = 1
  let harness: RealOwnerHarness | null = null

  // the bind the host plans for a bot chat with no MCP session: the empty grant plus contributions,
  // at the next revision, as the host's tool binder gives each bind
  const binder: MercuryChatBinder = async (input) => {
    const tools = contributor(input.ref, input.chatKey)
    const revision = (nextRevision += 1)
    bound.set(input.chatKey, tools)
    binds.set(input.chatKey, [
      ...(binds.get(input.chatKey) ?? []),
      { live: input.live, sessionId: input.sessionId, revision }
    ])
    return { grant: { ...emptyMercuryPolicyGrant('bot'), revision, tools }, settle: () => {} }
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
    opened = harness.service(binder)
    const client = await opened.client(botRef)
    return client.chat(`${key}-chat`, { title: key, cwd: harness.workspace })
  }

  async function delegateOnce(chat: MercuryChat, scenario: string): Promise<void> {
    const before = chat.admissions().length
    expect(await delegating(chat, scenario)).toMatchObject({ state: 'admitted' })
    await until(() => chat.admissions()[before]?.state === 'terminal', 'the research turn', 90_000)
  }

  function delegating(chat: MercuryChat, scenario: string): Promise<unknown> {
    model.scriptToolCall(scenario, MERCURY_DELEGATION_TOOL, {
      action: 'start',
      tasks: [{ goal: '[[mq:child]] Report what you found.' }]
    })
    return chat.submit(`[[mq:${scenario}]] Research it.`)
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
    const [runtime] = harness?.runtimes ?? []
    expect(runtime?.capabilities).toEqual(PIN.expect.runtimeCapabilities)
    expect(runtime?.ignored).toEqual([])
    expect(bound.get('open-chat')).toEqual([
      { name: MERCURY_DELEGATION_TOOL, source: 'delegation', required: true }
    ])
    await delegateOnce(chat, 'delegate-open')
    await until(() => model.forScenario('child').length > 0, 'the delegated child', 90_000)
  }, 240_000)

  it('takes delegation back from a chat attached through the cancel, for a send queued behind it too', async () => {
    const child = research('attached')
    const chat = await open('attached')
    expect(bound.get('attached-chat')).toEqual([
      { name: MERCURY_DELEGATION_TOOL, source: 'delegation', required: true }
    ])
    const children = model.forScenario('child').length
    const before = chat.admissions().length

    const canceling = assignments.cancelAssignment({ kind: 'owner' }, child.assignmentId, 'Enough')
    const queued = delegating(chat, 'delegate-queued')
    await canceling
    await queued
    await until(() => chat.admissions()[before]?.state === 'terminal', 'the queued turn', 90_000)

    expect(chat.status.state).toBe('attached')
    expect(bound.get('attached-chat')).toEqual([])
    await delegateOnce(chat, 'delegate-after-cancel')
    expect(model.forScenario('child')).toHaveLength(children)
  }, 240_000)

  it('leaves a newer binding in force when a stale revision is revoked', async () => {
    research('stale')
    const chat = await open('stale')
    // still open, so this revokes the bound revision and binds the same grant strictly higher
    await chat.revokeGrants('rebind')
    const [older, newer] = binds.get('stale-chat') ?? []
    if (!older || !newer) {
      throw new Error('expected two binds of the chat')
    }
    expect(newer.revision).toBeGreaterThan(older.revision)

    // a revoke that arrives late, naming the revision the rebind replaced
    await newer.live.connection
      .request('session.policy.revoke', { session_id: newer.sessionId, revision: older.revision })
      .catch(() => null)

    const report = readMercuryPolicyReport(
      await newer.live.connection.request('session.policy.get', { session_id: newer.sessionId })
    )
    expect(report).toMatchObject({ state: 'active', revision: newer.revision })
    expect(chat.status.state).toBe('attached')
    const children = model.forScenario('child').length
    await delegateOnce(chat, 'delegate-after-stale')
    await until(() => model.forScenario('child').length > children, 'the delegated child', 90_000)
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

  it('stops a delegated child already mid-call when its assignment is canceled, and takes nothing it sends after', async () => {
    const child = research('active')
    const chat = await open('active')
    const held = model.hold('child-held')
    // what the child would do next, once its model answers: a step outside the chat
    model.scriptToolCall('child-held', 'terminal', { command: 'printf ran >> child-effect.txt' })
    model.scriptToolCall('delegate-active', MERCURY_DELEGATION_TOOL, {
      action: 'start',
      tasks: [{ goal: '[[mq:child-held]] Report what you found.' }]
    })
    const before = chat.admissions().length
    expect(await chat.submit('[[mq:delegate-active]] Research it.')).toMatchObject({
      state: 'admitted'
    })
    await until(() => held.arrived(), 'the delegated child calling its model', 90_000)
    expect(chat.admissions()[before]?.state).not.toBe('terminal')

    // the child's model call is still open through the whole cancel; it answers only after
    await assignments.cancelAssignment({ kind: 'owner' }, child.assignmentId, 'Enough')
    expect(chat.admissions()[before]?.state).toBe('terminal')
    expect(bound.get('active-chat')).toEqual([])
    held.release()
    // time for a child that outlived its turn to show itself at the model
    await new Promise((resolve) => setTimeout(resolve, 3_000))

    expect(model.forScenario('child-held').filter(({ afterTool }) => afterTool)).toEqual([])
    expect(existsSync(join(harness?.workspace ?? '', 'child-effect.txt'))).toBe(false)
    // the stop was confirmed, so the canceled assignment has nothing unaccounted for
    expect(assignments.view(assignments.require(child.assignmentId))).toMatchObject({
      state: 'canceled',
      result: null,
      blockers: []
    })
    await expect(
      assignments.submitResult(
        { kind: 'bot', botId: BOT },
        {
          assignmentId: child.assignmentId,
          resultId: 'late-child',
          attempt: child.attempt,
          summary: 'TOOL_RESULT found after the cancel'
        }
      )
    ).rejects.toMatchObject({ code: 'canceled' })
  }, 240_000)
})
