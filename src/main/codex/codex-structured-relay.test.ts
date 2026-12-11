import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../shared/agent-session-journal-types'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session-record'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { DaemonClient } from '../daemon/client'
import {
  PROVIDER_RELAY_PROTOCOL_VERSION,
  type ProviderRelayAttachResult,
  type ProviderRelayDataEvent
} from '../daemon/daemon-provider-relay-protocol'
import { ProviderRelayPendingRequests } from '../daemon/provider-relay/provider-relay-pending-requests'
import { AgentSessionRelayAdoptionError } from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { CodexStructuredSessionAdapter } from './codex-structured-session-adapter'
import { identityFor, THREAD_ID } from './codex-structured-session-adapter-fixture'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

const SESSION = 'kept-codex'
const TURN = 'turn-1'
const ITEM = 'answer'
const FENCE = 8
const MESSAGE_KEY = agentJournalItemKey({
  provider: 'codex',
  threadId: THREAD_ID,
  turnId: TURN,
  ordinal: 1
})
const notification = (method: string, params: Record<string, unknown>) => ({
  method,
  params: { threadId: THREAD_ID, turnId: TURN, ...params }
})
const itemStart = notification('item/started', { item: { type: 'agentMessage', id: ITEM } })
const delta = (text: string) =>
  notification('item/agentMessage/delta', { itemId: ITEM, delta: text })
const itemEnd = (text: string) =>
  notification('item/completed', { item: { type: 'agentMessage', id: ITEM, text } })
const turnEnd = notification('turn/completed', { turn: { id: TURN, status: 'completed' } })
const cleanExit = { code: 0, signal: null }

function harness(input: {
  replay: readonly [number, unknown][]
  pending?: readonly [number, unknown][]
  truncatedThrough?: number
  threadReadFails?: boolean
  exit?: 'attach-reply' | 'during-read'
}) {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  const listeners = new Set<(event: unknown) => void>()
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  })
  vi.spyOn(client, 'onDisconnected').mockReturnValue(() => {})
  const stream = (event: string, payload: unknown) => {
    for (const listener of listeners) {
      listener({ type: 'event', sessionId: 'relay-1', event, payload })
    }
  }
  const line = (event: ProviderRelayDataEvent['event'], seq: number, value: unknown) =>
    stream(event, { seq, line: JSON.stringify(value) })
  let sequence = input.replay.at(-1)?.[0] ?? input.truncatedThrough ?? 0
  const send = (value: unknown) => line('relayData', ++sequence, value)
  const exitStream = () => stream('relayExit', cleanExit)
  const writes: Record<string, unknown>[] = []
  const request = vi.spyOn(client, 'request').mockImplementation(async (method, payload) => {
    if (method === 'relayAttach') {
      line('relayInitialize', 0, { id: 1, result: {} })
      for (const [seq, value] of input.pending ?? []) {
        line('relayPending', seq, value)
      }
      for (const [seq, value] of input.replay) {
        line('relayData', seq, value)
      }
      return {
        replayThroughSeq: sequence,
        initializeResultSent: true,
        maxClientRequestId: 41,
        pending: input.pending?.map(([seq]) => seq) ?? [],
        stderrTail: '',
        exit: input.exit === 'attach-reply' ? cleanExit : null,
        ...(input.truncatedThrough === undefined
          ? {}
          : { truncatedThrough: input.truncatedThrough })
      } satisfies ProviderRelayAttachResult
    }
    if (method === 'relayList') {
      return {
        relays: [
          {
            relayId: 'relay-1',
            chatKey: SESSION,
            pid: 123,
            spawnedAtMs: 1900,
            attached: false,
            exit: null,
            nextSeq: sequence + 1,
            ackedSeq: input.truncatedThrough ?? 0,
            pendingCount: input.pending?.length ?? 0
          }
        ]
      }
    }
    if (
      method === 'relayWrite' &&
      typeof payload === 'object' &&
      payload !== null &&
      'data' in payload &&
      typeof payload.data === 'string'
    ) {
      const message: Record<string, unknown> = JSON.parse(payload.data)
      writes.push(message)
      if (message.method === 'thread/read') {
        if (input.exit === 'during-read') {
          send(itemEnd('finished while closed'))
          send(turnEnd)
          exitStream()
        } else if (input.threadReadFails) {
          send({ id: message.id, error: { code: -32600, message: 'thread unavailable' } })
        } else {
          send({ id: message.id, result: { thread: { id: THREAD_ID, historyMode: 'paginated' } } })
        }
      } else if (message.method === 'thread/turns/list') {
        // Result before id, beyond the prefix: the reply must still cross the startup barrier.
        send({
          result: {
            data: [
              {
                id: TURN,
                status: 'inProgress',
                items: [
                  { type: 'userMessage', id: 'question' },
                  { type: 'agentMessage', id: ITEM }
                ]
              }
            ],
            marker: 'x'.repeat(5000)
          },
          id: message.id
        })
      } else if (typeof message.id === 'number') {
        send({ id: message.id, result: {} })
      }
    }
    return {}
  })
  const channel = new ProviderRelayChannel(client, PROVIDER_RELAY_PROTOCOL_VERSION, 'daemon-1')
  const process: AgentSessionProcessIdentity = {
    pid: 123,
    hostId: 'host-1',
    processStartTimeMs: 1900,
    spawnToken: 'original-token',
    relay: {
      relayId: 'relay-1',
      daemonInstance: 'daemon-1',
      protocolVersion: PROVIDER_RELAY_PROTOCOL_VERSION
    }
  }
  const rows = new Map<string, AgentJournalItemBody>([
    [
      MESSAGE_KEY,
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'hello' }]
      }
    ]
  ])
  const saved = Promise.withResolvers<{ ok: true }>()
  const written = vi.fn(() => saved.promise)
  const events: StructuredAgentSessionEventSink = {
    appendItem: (identity, body) => {
      rows.set(agentJournalItemKey(identity), body)
    },
    appendTombstone: (identity) => {
      rows.delete(agentJournalItemKey(identity))
    },
    publish: () => {},
    written
  }
  const ended = vi.fn()
  const exitObserved = Promise.withResolvers<void>()
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: 'codex',
      args: ['app-server'],
      cwd: '/workspace',
      codexHome: null,
      resumeThreadId: THREAD_ID
    }),
    openRelay: async () => ({
      channel,
      pid: process.pid,
      relayId: 'relay-1',
      reattaching: true,
      fromSeq: 0,
      knownReleasedThrough: input.truncatedThrough ?? 0,
      process
    }),
    onEvent: (event) => {
      if (event.type === 'ended') {
        ended(event)
        exitObserved.resolve()
      }
    }
  })
  const onSpawned = vi.fn(async () => {})
  return {
    adapter,
    request,
    writes,
    rows,
    saved,
    written,
    send,
    ended,
    onSpawned,
    exitStream,
    exitObserved: exitObserved.promise,
    ackWanted: () => stream('relayAckWanted', { seq: sequence }),
    open: async () => {
      const claimed = await adapter.acquire({
        identity: identityFor(SESSION),
        fence: FENCE,
        spawnToken: process.spawnToken,
        onSpawned,
        events
      })
      expect(claimed.process).toEqual(process)
      return adapter.open({
        sessionId: SESSION,
        fence: FENCE,
        acquisitionGeneration: claimed.acquisitionGeneration,
        signal: new AbortController().signal
      })
    }
  }
}

it('reads the kept thread over held replay, restores only outstanding requests and acks durable stream checkpoints', async () => {
  const prompt = {
    id: 'pending',
    method: 'item/commandExecution/requestApproval',
    params: { itemId: 'pending-command', threadId: THREAD_ID, turnId: TURN }
  }
  const h = harness({
    replay: [
      [7, itemStart],
      [
        8,
        {
          ...prompt,
          id: 'already-answered',
          params: { ...prompt.params, itemId: 'answered-command' }
        }
      ],
      [9, prompt],
      [10, delta('hello')],
      [11, delta(' world')]
    ],
    pending: [[9, prompt]]
  })
  const opened = await h.open()
  expect(opened.link).toBeUndefined()
  expect(h.onSpawned).toHaveBeenCalledWith(expect.objectContaining({ processStartTimeMs: 1900 }))
  expect(h.writes[0]).toMatchObject({
    id: 42,
    method: 'thread/read',
    params: { threadId: THREAD_ID, includeTurns: false }
  })
  expect(h.writes[1]).toMatchObject({
    id: 43,
    method: 'thread/turns/list',
    params: { threadId: THREAD_ID, itemsView: 'full' }
  })
  expect([...h.rows.values()].filter((row) => row.kind === 'approval')).toEqual([
    expect.objectContaining({ resolution: expect.objectContaining({ state: 'pending' }) })
  ])
  expect(
    h.writes.some(
      (frame) =>
        frame.method === 'initialize' ||
        frame.method === 'initialized' ||
        frame.method === 'thread/resume'
    )
  ).toBe(false)

  h.ackWanted()
  expect(h.written).toHaveBeenCalledOnce()
  expect(h.request.mock.calls.some(([method]) => method === 'relayAck')).toBe(false)
  expect(h.rows.get(MESSAGE_KEY)).toMatchObject({ blocks: [{ text: 'hello world' }] })
  await expect(h.adapter.cancelTurn({ sessionId: SESSION, fence: FENCE })).resolves.toMatchObject({
    cancelled: true,
    turnId: TURN
  })
  expect(h.writes).toContainEqual(
    expect.objectContaining({
      method: 'turn/interrupt',
      params: { threadId: THREAD_ID, turnId: TURN }
    })
  )

  const detaching = h.adapter.detachForRestart(SESSION, FENCE)
  h.saved.resolve({ ok: true })
  await expect(detaching).resolves.toBe(true)
  expect(h.request.mock.calls).toContainEqual(
    expect.arrayContaining(['relayAck', expect.objectContaining({ keepFrom: 7 })])
  )
  expect(h.ended).not.toHaveBeenCalled()
})

it('restores only the current Codex approval callback and answers it once after reattach', async () => {
  const prompt = (id: string, itemId: string) => ({
    id,
    method: 'item/commandExecution/requestApproval',
    params: { itemId, threadId: THREAD_ID, turnId: TURN }
  })
  const old = prompt('old', 'replaced-command')
  const current = prompt('new', 'replaced-command')
  const withdrawn = prompt('withdrawn', 'withdrawn-command')
  const index = new ProviderRelayPendingRequests()
  const pending = () =>
    index.records().map(({ seq, line }): [number, unknown] => [seq, JSON.parse(line)])
  const output = (seq: number, value: unknown) =>
    index.observeAgentLine({ seq, line: JSON.stringify(value) })

  output(7, old)
  output(8, withdrawn)
  const initial = harness({ replay: [[8, withdrawn]], pending: pending() })
  await initial.open()
  const previousIds = [...initial.rows.entries()]
    .filter(([, row]) => row.kind === 'approval')
    .map(([id]) => id)
  expect(previousIds).toHaveLength(2)
  for (const id of previousIds) {
    expect(initial.adapter.holdsCoordinatorApproval(SESSION, FENCE, id)).toBe(true)
  }
  initial.saved.resolve({ ok: true })
  await expect(initial.adapter.detachForRestart(SESSION, FENCE)).resolves.toBe(true)

  const stale = notification('serverRequest/resolved', { requestId: 'old' })
  const unrelated = notification('serverRequest/resolved', {
    threadId: 'other-thread',
    requestId: 'new'
  })
  const exact = notification('serverRequest/resolved', { requestId: 'withdrawn' })
  const detachedOutput: [number, unknown][] = [
    [9, current],
    [10, stale],
    [11, unrelated],
    [12, exact]
  ]
  for (const [seq, value] of detachedOutput) {
    output(seq, value)
  }
  const restored = harness({
    replay: [[7, old], [8, withdrawn], ...detachedOutput],
    pending: pending()
  })
  await restored.open()
  const answer = (itemId: string, fence = FENCE) =>
    restored.adapter.answerPrompt({
      sessionId: SESSION,
      itemId,
      fence,
      kind: 'approval',
      response: { kind: 'option', optionId: 'decline' },
      commit: async () => {}
    })
  for (const id of previousIds) {
    expect(restored.adapter.holdsCoordinatorApproval(SESSION, FENCE, id)).toBe(false)
    await expect(answer(id)).rejects.toThrow('no longer waiting on')
  }
  const currentIds = [...restored.rows.entries()]
    .filter(([, row]) => row.kind === 'approval')
    .map(([id]) => id)
  expect(currentIds).toHaveLength(1)
  const [currentId] = currentIds
  expect(restored.adapter.holdsCoordinatorApproval(SESSION, FENCE, currentId)).toBe(true)
  await expect(answer(currentId, FENCE - 1)).rejects.toThrow('no longer waiting on')
  await expect(answer(currentId)).resolves.toBeUndefined()
  await expect(answer(currentId)).rejects.toThrow('no longer waiting on')
  expect(restored.writes.filter((frame) => !('method' in frame))).toEqual([
    { id: 'new', result: { decision: 'decline' } }
  ])
  restored.saved.resolve({ ok: true })
  await expect(restored.adapter.detachForRestart(SESSION, FENCE)).resolves.toBe(true)
})

it('preserves a saved prefix when capped replay begins mid-item and retires its split row at completion', async () => {
  const h = harness({ truncatedThrough: 20, replay: [[21, delta(' world')]] })
  await h.open()
  h.ackWanted()
  expect(h.rows.get(MESSAGE_KEY)).toMatchObject({ blocks: [{ text: 'hello' }] })
  expect([...h.rows.values()]).toContainEqual(
    expect.objectContaining({ blocks: [expect.objectContaining({ text: ' world' })] })
  )
  h.send(itemEnd('hello world'))
  expect([...h.rows.values()].filter((row) => row.kind === 'message')).toEqual([
    expect.objectContaining({ blocks: [expect.objectContaining({ text: 'hello world' })] })
  ])
  h.saved.resolve({ ok: true })
  await expect(h.adapter.detachForRestart(SESSION, FENCE)).resolves.toBe(true)
})

it('detaches unread output after a failed thread-read without closing the kept process', async () => {
  const h = harness({
    threadReadFails: true,
    replay: [
      [5, itemStart],
      [6, delta('new content')]
    ]
  })
  await expect(h.open()).rejects.toBeInstanceOf(AgentSessionRelayAdoptionError)
  expect(h.rows.get(MESSAGE_KEY)).toMatchObject({ blocks: [{ text: 'hello' }] })
  expect(h.request.mock.calls.map(([method]) => method)).toEqual([
    'relayAttach',
    'relayWrite',
    'relayDetach'
  ])
  expect(h.adapter.hasOwnedAcquisition(SESSION)).toBe(false)
  expect(h.ended).not.toHaveBeenCalled()
})

it('replays a known-exited relay and waits for its last stream records and journal write before reporting exit', async () => {
  const h = harness({
    exit: 'attach-reply',
    replay: [
      [1, notification('turn/started', { turn: { id: TURN } })],
      [2, notification('item/started', { item: { type: 'userMessage', id: 'question' } })],
      [3, itemStart],
      [4, delta('hello')]
    ]
  })
  await expect(h.open()).resolves.not.toHaveProperty('link')
  expect(h.writes).toEqual([])
  expect(h.ended).not.toHaveBeenCalled()

  h.send(itemEnd('hello after restart'))
  h.send(turnEnd)
  h.exitStream()
  await Promise.resolve()
  expect(h.rows.get(MESSAGE_KEY)).toMatchObject({ blocks: [{ text: 'hello after restart' }] })
  expect([...h.rows.values()].map(readAgentJournalTurn)).toContainEqual(
    expect.objectContaining({ turnId: TURN, state: 'completed' })
  )
  expect(h.ended).not.toHaveBeenCalled()
  expect(h.request.mock.calls.some(([method]) => method === 'relayAck')).toBe(false)

  h.saved.resolve({ ok: true })
  await h.exitObserved
  expect(h.ended).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: 'ended',
      cause: 'unexpected-exit',
      sessionId: SESSION,
      fence: FENCE
    })
  )
})

it('replays a retained tail when Codex exits during thread/read without replacing another message', async () => {
  const h = harness({
    exit: 'during-read',
    replay: [
      [8, itemStart],
      [9, delta('finished')]
    ]
  })
  await expect(h.open()).resolves.not.toHaveProperty('link')
  expect(h.writes.map((frame) => frame.method)).toEqual(['thread/read'])
  expect(h.rows.get(MESSAGE_KEY)).toMatchObject({ blocks: [{ text: 'hello' }] })
  expect(
    h.rows.get(
      agentJournalItemKey({
        provider: 'quirky',
        clientMessageId: `codex-item:${THREAD_ID}:${ITEM}`
      })
    )
  ).toMatchObject({ blocks: [{ text: 'finished while closed' }] })
  expect(h.ended).not.toHaveBeenCalled()

  h.saved.resolve({ ok: true })
  await h.exitObserved
  expect(h.ended).toHaveBeenCalledOnce()
})
