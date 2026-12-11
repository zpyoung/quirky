import '../unused-default-rpc-methods.test-fixture'
import { beforeEach, describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_SESSION_MENTION_ITEM_CAPABILITY,
  incomingMentionItemIdentity,
  outgoingMentionItemIdentity,
  type AgentJournalMentionItem
} from '../../../../shared/agent-session-mention-item'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime-client-capabilities'
import { writeStructuredAgentSessionMention } from '../../../native-chat/agent-session-wire/structured-agent-session-mentions'
import {
  COORDINATOR,
  PEER_CHAT,
  call,
  db,
  dispatcher as orchestration,
  host,
  openChat,
  request,
  runtime
} from '../../structured-chat-coordinator-mail-rig.test-fixture'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { idOf } from '../orchestration-session-caller-test-fixture'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'
import { STRUCTURED_AGENT_SESSION_METHODS } from './structured-agent-session'

const current = {
  clientKind: 'runtime',
  callerScope: { kind: 'runtime-paired', grants: [] },
  pairedDeviceId: 'fixture-device',
  clientCapabilities: remoteRuntimeClientCapabilities([STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])
} satisfies RpcDispatchStreamingOptions
const legacy = {
  ...current,
  clientCapabilities: current.clientCapabilities.filter(
    (capability) => capability !== AGENT_SESSION_MENTION_ITEM_CAPABILITY
  )
}
const internal = { caller: DESKTOP_RPC_CALLER }

const outgoing: AgentJournalMentionItem = {
  kind: 'mention',
  direction: 'outgoing',
  pingId: 'ping_abcdefgh',
  origin: 'user',
  peer: { handle: 'neon', sessionId: PEER_CHAT, terminalHandle: null, agent: 'codex', name: null },
  text: 'Check the cache settings.',
  hop: 1,
  delivery: 'queued'
}
const incoming: AgentJournalMentionItem = {
  kind: 'mention',
  direction: 'incoming',
  pingId: 'ping_ijklmnop',
  replyTo: outgoing.pingId,
  origin: 'agent',
  peer: outgoing.peer,
  text: 'The cache is ready.',
  hop: 2
}
const foreign: AgentJournalMentionItem = {
  ...outgoing,
  pingId: 'ping_qrstuvwx',
  peer: { ...outgoing.peer, handle: 'tide', sessionId: COORDINATOR },
  text: 'Separate owner journal fixture.'
}

let dispatcher: RpcDispatcher
beforeEach(() => {
  dispatcher = new RpcDispatcher({ runtime, methods: STRUCTURED_AGENT_SESSION_METHODS })
})

async function append(sessionId: string, body: AgentJournalMentionItem) {
  const identity =
    body.direction === 'outgoing'
      ? outgoingMentionItemIdentity(body.pingId)
      : incomingMentionItemIdentity(body.pingId)
  const journal = await host.conversationJournal(sessionId)
  await writeStructuredAgentSessionMention({
    store: host.deps.store,
    sessionId,
    journal,
    identity,
    body
  })
  await host.flushStreamedEvents(sessionId)
  const item = (await host.journalSnapshot(sessionId)).items.find(
    (row) => row.itemId === agentJournalItemKey(identity)
  )
  if (!item) {
    throw new Error(`Missing fixture mention ${body.pingId}`)
  }
  expect(item.body).toEqual(body)
  return item
}

async function wire(
  method: string,
  params: Record<string, unknown>,
  client: RpcDispatchStreamingOptions
) {
  const frames: unknown[] = []
  await dispatcher.dispatchStreaming(
    request(method, { sessionId: COORDINATOR, ...params }),
    (raw) => frames.push(JSON.parse(raw)),
    client
  )
  return frames
}

describe('mention items at the RPC boundary', () => {
  it.each([
    { reader: 'negotiated peer without mention items', client: legacy, downgrade: true },
    { reader: 'current negotiated peer', client: current, downgrade: false },
    { reader: 'internal desktop caller', client: internal, downgrade: false }
  ])('serializes history and live events for $reader', async ({ client, downgrade }) => {
    const selected = await openChat(COORDINATOR)
    const other = await openChat(PEER_CHAT)
    const sent = await append(COORDINATOR, outgoing)
    const unrelated = await append(PEER_CHAT, foreign)
    const foreignBefore = await host.journalSnapshot(PEER_CHAT)
    const expectedSent = downgrade
      ? { ...sent, body: { kind: 'status', text: 'To @neon: Check the cache settings.' } }
      : sent
    const sessionId = COORDINATOR
    const history = await wire('agentSession.history', { direction: 'tail' }, client)
    expect(history).toMatchObject([
      {
        ok: true,
        result: { ok: true, page: { sessionId, items: expect.arrayContaining([expectedSent]) } }
      }
    ])
    const detail = await wire('agentSession.item', { itemId: sent.itemId }, client)
    expect(detail).toMatchObject([{ ok: true, result: { item: expectedSent } }])
    const wrongItem = await wire('agentSession.item', { itemId: unrelated.itemId }, client)
    expect(wrongItem).toMatchObject([{ ok: true, result: { item: null } }])

    const stream = new AbortController()
    try {
      const subscriber = { ...client, signal: stream.signal }
      const live = await wire('agentSession.subscribe', {}, subscriber)
      const reset = await wire(
        'agentSession.subscribe',
        { cursor: { epoch: 'retired-epoch', sequence: 1 } },
        subscriber
      )
      expect(live).toContainEqual(
        expect.objectContaining({
          ok: true,
          result: expect.objectContaining({
            type: 'snapshot',
            sessionId,
            page: expect.objectContaining({ items: expect.arrayContaining([expectedSent]) })
          })
        })
      )
      expect(reset).toContainEqual(
        expect.objectContaining({
          ok: true,
          result: expect.objectContaining({
            type: 'reset',
            reset: 'epoch_changed',
            sessionId,
            page: expect.objectContaining({ items: expect.arrayContaining([expectedSent]) })
          })
        })
      )
      const reply = await append(COORDINATOR, incoming)
      const expectedReply = downgrade
        ? { ...reply, body: { kind: 'status', text: '@neon replied: The cache is ready.' } }
        : reply
      const { cursor } = await host.journalSnapshot(COORDINATOR)
      expect(live).toContainEqual(
        expect.objectContaining({
          ok: true,
          result: expect.objectContaining({
            type: 'batch',
            sessionId,
            batch: expect.objectContaining({ cursor, items: [expectedReply] })
          })
        })
      )
      const serialized = JSON.stringify([history, detail, wrongItem, live, reset])
      expect(serialized).not.toContain(unrelated.itemId)
      expect(serialized).not.toContain(foreign.text)
      if (downgrade) {
        expect(serialized).not.toContain('"pingId":')
        expect(serialized).not.toContain('"replyTo":')
      }
      expect(await host.journalSnapshot(PEER_CHAT)).toEqual(foreignBefore)
      expect(await host.readItemBody(COORDINATOR, sent.itemId)).toEqual(outgoing)
      expect(selected.turns).toEqual([])
      expect(other.turns).toEqual([])
    } finally {
      stream.abort()
    }
  })

  it('does not turn either paired reader into the owner of a separate Run', async () => {
    await openChat(COORDINATOR)
    await openChat(PEER_CHAT)
    const runId = idOf(
      (
        await call(
          'orchestration.runCreate',
          { objective: 'Separate owner fixture' },
          { sessionId: PEER_CHAT }
        )
      ).run
    )
    const mailbox = `run:${runId}`
    const row = db.insertMessage({
      from: 'term_worker',
      to: mailbox,
      runId,
      subject: 'Separate owner mailbox fixture.',
      type: 'status'
    })
    const original = db.getMessageById(row.id)
    const generation = db.getRun(runId)?.consumer_generation
    for (const client of [legacy, current]) {
      const frames: unknown[] = []
      await orchestration.dispatchStreaming(
        request('orchestration.check', { run: runId }, { sessionId: PEER_CHAT }),
        (raw) => frames.push(JSON.parse(raw)),
        client
      )
      expect(frames).toMatchObject([{ ok: false, error: { code: 'session_caller_host_boundary' } }])
      const serialized = JSON.stringify(frames)
      expect(serialized).not.toContain(row.id)
      expect(serialized).not.toContain('Separate owner mailbox fixture.')
    }
    await expect(
      orchestration.dispatch(
        request('orchestration.check', { run: runId }, { sessionId: COORDINATOR })
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
    expect(db.getMessageById(row.id)).toEqual(original)
    expect(db.getRun(runId)?.consumer_generation).toBe(generation)
    await expect(
      orchestration.dispatch(
        request('orchestration.check', { run: runId, peek: true }, { sessionId: PEER_CHAT })
      )
    ).resolves.toMatchObject({ ok: true, result: { runId, count: 1, messages: [{ id: row.id }] } })
  })
})
