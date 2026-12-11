import { describe, expect, it, vi } from 'vitest'
import { AGENT_MENTION_ERROR_CODES as CODES } from '../../../shared/agent-mention-types'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import type { AgentJournalMentionItem } from '../../../shared/agent-session-mention-item'
import { readAgentMessageSource } from '../../../shared/agent-session-message-source'
import { AGENT_MENTION_MAX_HOPS, AgentMentionLoopGuard } from './agent-mention-loop-guard'
import {
  AgentMentionService,
  type AgentMentionHeldFate,
  type AgentMentionHostPort
} from './agent-mention-service'
import {
  chatRecord,
  mentionTestDirectory,
  mentionTestStore
} from './agent-mention-test-store.test-fixture'

const ALPHA = 'claude_aaaaaaaa_0001'
const NEON = 'codex_bbbbbbbb_0001'
let minted = 0

/** Stands in for the agent-session host: what each chat was sent as a turn, and what it shows. */
function recordingHost(
  options: {
    /** Settles the held ping before the send answers, as a fast terminal write can. */
    settleBeforeAnswer?: AgentMentionHeldFate
  } = {}
) {
  const turns: { sessionId: string; body: AgentJournalMessageItem }[] = []
  const shown: { sessionId: string; body: AgentJournalMentionItem }[] = []
  const held: ((fate: AgentMentionHeldFate) => void)[] = []
  const port: AgentMentionHostPort = {
    sendTurn: async ({ sessionId, body }) => {
      turns.push({ sessionId, body })
      return { delivery: 'accepted' }
    },
    sendTerminal: async ({ onSettled }) => {
      if (onSettled) {
        held.push(onSettled)
      }
      if (options.settleBeforeAnswer) {
        onSettled?.(options.settleBeforeAnswer)
      }
      return 'pending'
    },
    writeMention: async (sessionId, body) => {
      shown.push({ sessionId, body })
    },
    findOutgoingMention: async (root, pingId) =>
      shown.find(
        (each) =>
          each.sessionId === root &&
          each.body.direction === 'outgoing' &&
          each.body.pingId === pingId
      )?.body ?? null
  }
  return { port, turns, shown, held }
}

/** The outgoing item's revisions in the sender's chat, oldest first. */
function outgoingStatuses(host: ReturnType<typeof recordingHost>, pingId: string) {
  return host.shown
    .filter((each) => each.body.direction === 'outgoing' && each.body.pingId === pingId)
    .map((each) => ({ sessionId: each.sessionId, delivery: each.body.delivery }))
}

async function setup(
  options: { guard?: AgentMentionLoopGuard; host?: ReturnType<typeof recordingHost> } = {}
) {
  const store = mentionTestStore([chatRecord(ALPHA), chatRecord(NEON, { provider: 'codex' })])
  const directory = mentionTestDirectory(store, {
    list: () => [
      { terminalHandle: 'term_recipient', agent: 'codex', name: null, workspaceId: null }
    ],
    deliver: async () => 'pending'
  })
  await directory.rename({ terminalHandle: 'term_recipient', handle: 'receiver' })
  await directory.rename({ sessionId: ALPHA, handle: 'alpha' })
  await directory.rename({ sessionId: NEON, handle: 'neon' })
  const host = options.host ?? recordingHost()
  const service = new AgentMentionService({
    directory,
    host: host.port,
    ...(options.guard ? { guard: options.guard } : {}),
    newPingId: () => `ping_1764800000000_${String(++minted).padStart(16, '0')}`
  })
  return { service, host, store, directory }
}

function turnText(body: AgentJournalMessageItem): string {
  const [block] = body.blocks
  return block?.type === 'text' ? block.text : ''
}

describe('AgentMentionService', () => {
  it("delivers a user's ping to the target only, and shows the reply in the origin chat without a turn", async () => {
    const { service, host } = await setup()

    const ping = await service.send({
      sender: { kind: 'user', sessionId: ALPHA },
      to: '@neon',
      text: 'check the failing test'
    })
    expect(ping).toMatchObject({ origin: 'user', hop: 0, delivery: 'accepted' })
    expect(host.turns.map((turn) => turn.sessionId)).toEqual([NEON])
    const [delivered] = host.turns
    expect(turnText(delivered.body)).toContain('check the failing test')
    expect(turnText(delivered.body)).toContain(`quirky chat ping @alpha --reply-to ${ping.pingId}`)
    expect(readAgentMessageSource(delivered.body.from)?.orchestration).toMatchObject({
      message: 'ping',
      pingId: ping.pingId,
      origin: 'user',
      handle: 'alpha'
    })

    const reply = await service.send({
      sender: { kind: 'agent-session', sessionId: NEON },
      to: '@alpha',
      replyTo: ping.pingId,
      text: 'fixed in 3f2a1c'
    })
    expect(reply).toMatchObject({ delivery: 'shown', hop: 1 })
    expect(host.turns.map((turn) => turn.sessionId)).toEqual([NEON])
    expect(host.shown).toContainEqual({
      sessionId: ALPHA,
      body: expect.objectContaining({
        direction: 'incoming',
        replyTo: ping.pingId,
        text: 'fixed in 3f2a1c',
        peer: expect.objectContaining({ handle: 'neon' })
      })
    })
  })

  it("delivers the reply to an agent's ping back to that agent as a turn", async () => {
    const { service, host } = await setup()

    const ping = await service.send({
      sender: { kind: 'agent-session', sessionId: ALPHA },
      to: 'neon',
      text: 'which branch?'
    })
    await service.send({
      sender: { kind: 'agent-session', sessionId: NEON },
      to: '@alpha',
      replyTo: ping.pingId,
      text: 'main'
    })

    expect(host.turns.map((turn) => turn.sessionId)).toEqual([NEON, ALPHA])
    expect(turnText(host.turns[1].body)).toContain(`[Quirky reply from @neon`)
    expect(host.shown.filter((each) => each.body.direction === 'incoming')).toEqual([])
  })

  it("still routes a reply to the user after a restart, from the origin chat's journal", async () => {
    const host = recordingHost()
    const before = await setup({ host })
    const ping = await before.service.send({
      sender: { kind: 'user', sessionId: ALPHA },
      to: '@neon',
      text: 'status?'
    })
    const after = await setup({ host })

    await expect(
      after.service.send({
        sender: { kind: 'agent-session', sessionId: NEON },
        to: '@alpha',
        replyTo: ping.pingId,
        text: 'green'
      })
    ).resolves.toMatchObject({ delivery: 'shown' })
    expect(host.turns.map((turn) => turn.sessionId)).toEqual([NEON])
  })

  it('refuses a reply to a ping that was not sent to the replier', async () => {
    const { service } = await setup()
    await expect(
      service.send({
        sender: { kind: 'agent-session', sessionId: NEON },
        to: '@alpha',
        replyTo: 'ping_1764800000000_ffffffffffffffff',
        text: 'hi'
      })
    ).rejects.toMatchObject({ code: CODES.replyUnknown })
  })

  it('stops two agents replying to each other past the hop limit', async () => {
    const { service, host } = await setup()
    let last = await service.send({
      sender: { kind: 'agent-session', sessionId: ALPHA },
      to: '@neon',
      text: 'ping'
    })
    const sides = [NEON, ALPHA]
    for (let turn = 0; last.hop < AGENT_MENTION_MAX_HOPS; turn += 1) {
      const sender = sides[turn % 2]
      last = await service.send({
        sender: { kind: 'agent-session', sessionId: sender },
        to: sender === NEON ? '@alpha' : '@neon',
        replyTo: last.pingId,
        text: 'pong'
      })
    }
    const delivered = host.turns.length

    await expect(
      service.send({
        sender: { kind: 'agent-session', sessionId: last.to.sessionId ?? '' },
        to: last.to.sessionId === NEON ? '@alpha' : '@neon',
        replyTo: last.pingId,
        text: 'pong'
      })
    ).rejects.toMatchObject({ code: CODES.loopGuard })
    expect(host.turns).toHaveLength(delivered)
  })

  it('caps how fast one agent can ping another, and never caps the person', async () => {
    let now = 1_000_000
    const { service } = await setup({ guard: new AgentMentionLoopGuard(() => now) })
    const agentPing = () =>
      service.send({ sender: { kind: 'agent-session', sessionId: ALPHA }, to: '@neon', text: 'x' })

    for (let sent = 0; sent < 8; sent += 1) {
      await agentPing()
    }
    await expect(agentPing()).rejects.toMatchObject({ code: CODES.rateLimited })
    await expect(
      service.send({ sender: { kind: 'user', sessionId: ALPHA }, to: '@neon', text: 'x' })
    ).resolves.toMatchObject({ origin: 'user' })
    now += 61_000
    await expect(agentPing()).resolves.toMatchObject({ origin: 'agent' })
  })

  it.each([
    ['delivered when its turn takes it', 'accepted'],
    ['not delivered once dropped', 'undelivered']
  ] as const)("revises the sender's held terminal ping as %s, in place", async (_case, fate) => {
    const host = recordingHost()
    const { service } = await setup({ host })
    const ping = await service.send({
      sender: { kind: 'user', sessionId: ALPHA },
      to: '@receiver',
      text: 'after your turn'
    })
    expect(ping.delivery).toBe('pending')

    host.held[0]?.(fate)
    await vi.waitFor(() => expect(outgoingStatuses(host, ping.pingId)).toHaveLength(2))

    expect(outgoingStatuses(host, ping.pingId)).toEqual([
      { sessionId: ALPHA, delivery: 'pending' },
      { sessionId: ALPHA, delivery: fate }
    ])
  })

  it('writes the settled status first when the ping settles before the send answers', async () => {
    const host = recordingHost({ settleBeforeAnswer: 'accepted' })
    const { service } = await setup({ host })
    const ping = await service.send({
      sender: { kind: 'user', sessionId: ALPHA },
      to: '@receiver',
      text: 'quick one'
    })

    expect(outgoingStatuses(host, ping.pingId)).toEqual([
      { sessionId: ALPHA, delivery: 'accepted' }
    ])
  })
})
