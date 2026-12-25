import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../shared/agent-session-journal-types'
import {
  agentSessionPromptQuestions,
  legacyAgentSessionSelectedOptionId
} from '../../shared/agent-session-question-answer'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session-record'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { DaemonClient } from '../daemon/client'
import * as daemonProcessInspection from '../daemon/daemon-process-inspection'
import {
  PROVIDER_RELAY_PROTOCOL_VERSION,
  type ProviderRelayAttachResult,
  type ProviderRelayDataEvent
} from '../daemon/daemon-provider-relay-protocol'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/journal-host-database-test-support'
import { AgentSessionRelayAdoptionError } from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'
import {
  createDeferredStructuredAgentSessionEventSink,
  type StructuredAgentSessionEventSink
} from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../native-chat/agent-session-wire/structured-agent-session-logger-test-support'
import * as relayConnection from '../provider-relay/connect-provider-relay-channel'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { CodexStructuredSessionAdapter } from './codex-structured-session-adapter'
import { identityFor, THREAD_ID } from './codex-structured-session-adapter-fixture'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
const journals = createTrackedJournalOpener()
let root: string | undefined
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await journals.closeAll()
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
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
  events?: StructuredAgentSessionEventSink
}) {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  const listeners = new Set<(event: unknown) => void>()
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  })
  let disconnected: (() => void) | undefined
  vi.spyOn(client, 'onDisconnected').mockImplementation((listener) => {
    disconnected = listener
    return () => {}
  })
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
  const events: StructuredAgentSessionEventSink = input.events ?? {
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
    loseDaemon: () => disconnected?.(),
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

it('ends a chat whose daemon died once its Codex process group is gone', async () => {
  vi.spyOn(relayConnection, 'connectProviderRelayChannel').mockResolvedValue(null)
  vi.spyOn(daemonProcessInspection, 'inspectProcessSignal').mockReturnValue('missing')
  const h = harness({ replay: [[1, itemStart]] })
  await h.open()

  h.loseDaemon()
  await h.exitObserved
  expect(h.ended).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ cause: 'unexpected-exit', sessionId: SESSION, fence: FENCE })
  )
  await expect(h.adapter.closeSession(SESSION)).resolves.toBe(true)
  expect(h.adapter.hasOwnedAcquisition(SESSION)).toBe(false)
  expect(h.ended).toHaveBeenCalledOnce()
})

it('keeps a chat whose lost Codex still runs until a later close can prove it gone', async () => {
  vi.spyOn(relayConnection, 'connectProviderRelayChannel').mockResolvedValue(null)
  const group = vi
    .spyOn(daemonProcessInspection, 'inspectProcessSignal')
    .mockReturnValue('occupied')
  const h = harness({ replay: [[1, itemStart]] })
  await h.open()

  h.loseDaemon()
  const whileRunning = h.adapter.closeSession(SESSION)
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(whileRunning).resolves.toBe(false)
  expect(h.ended).not.toHaveBeenCalled()
  expect(h.adapter.hasOwnedAcquisition(SESSION)).toBe(true)

  group.mockReturnValue('missing')
  await expect(h.adapter.closeSession(SESSION)).resolves.toBe(true)
  expect(h.ended).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ cause: 'requested-close' })
  )
  expect(h.adapter.hasOwnedAcquisition(SESSION)).toBe(false)
})

const QUESTIONS = {
  id: 'ask',
  method: 'item/tool/requestUserInput',
  params: {
    itemId: 'ask-1',
    threadId: THREAD_ID,
    turnId: TURN,
    questions: [
      { id: 'color', question: 'Which color?', options: [{ label: 'Red' }, { label: 'Blue' }] },
      { id: 'name', question: 'Which name?' }
    ]
  }
}
const FULL_REPLY = {
  id: 'ask',
  result: { answers: { color: { answers: ['Blue'] }, name: { answers: ['Fern'] } } }
}

async function questionChat() {
  root = await mkdtemp(join(tmpdir(), 'quirky-codex-relay-questions-'))
  const journal = await journals.open({ identity: identityFor(SESSION), stateDirectory: root })
  const questionRows = () =>
    journal
      .snapshot()
      .items.flatMap((item) =>
        item.body.kind === 'question' ? [{ ...item, body: item.body }] : []
      )
  return {
    questionStates: () => questionRows().map((row) => row.body.resolution.state),
    /** One run of Quirky over the kept agent and the chat's one journal. */
    launch: async () => {
      const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging(SESSION))
      deferred.bind({ journal, fence: FENCE, publish: () => {} })
      const run = harness({
        replay: [[1, QUESTIONS]],
        pending: [[1, QUESTIONS]],
        events: deferred.sink
      })
      await run.open()
      await deferred.drained()
      return {
        send: run.send,
        drained: deferred.drained,
        /** Waits for the writes already issued. */
        quit: () => run.adapter.detachForRestart(SESSION, FENCE),
        replies: () => run.writes.filter((frame) => frame.id === QUESTIONS.id),
        answer: async (
          question: string,
          choice: { optionIds: string[]; other?: string },
          options: { savedByOlderBuild?: true; afterCommit?: () => Promise<unknown> } = {}
        ) => {
          const row = questionRows().find(({ body }) => body.question === question)
          const identity = row && parseAgentJournalItemKey(row.itemId)
          if (!row || !identity) {
            throw new Error(`${question} was not asked`)
          }
          const answers = [{ questionId: agentSessionPromptQuestions(row.body)[0].id, ...choice }]
          await run.adapter.answerPrompt({
            sessionId: SESSION,
            itemId: row.itemId,
            kind: 'question',
            response: { kind: 'answers', answers },
            fence: FENCE,
            commit: async () => {
              await journal.appendItem(
                identity,
                {
                  ...row.body,
                  resolution: {
                    state: 'resolved',
                    selectedOptionId: legacyAgentSessionSelectedOptionId(row.body, answers),
                    ...(options.savedByOlderBuild ? {} : { answers }),
                    resolvedBy: 'desktop',
                    resolvedAt: 1
                  }
                },
                { fence: FENCE, turnScope: row.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE }
              )
              await options.afterCommit?.()
            }
          })
        }
      }
    }
  }
}

it('replies with an answer given before a restart once the remaining question is answered', async () => {
  const chat = await questionChat()
  const first = await chat.launch()
  await first.answer('Which color?', { optionIds: ['color:Blue'] })
  await expect(first.quit()).resolves.toBe(true)
  expect(first.replies()).toEqual([])

  const second = await chat.launch()
  expect(chat.questionStates()).toEqual(['resolved', 'pending'])
  await second.answer('Which name?', { optionIds: [], other: 'Fern' })
  await expect(second.quit()).resolves.toBe(true)
  expect(second.replies()).toEqual([FULL_REPLY])
})

it('replies at once after a restart when every answer was saved but none was sent', async () => {
  const chat = await questionChat()
  const first = await chat.launch()
  await first.answer('Which color?', { optionIds: ['color:Blue'] }, { savedByOlderBuild: true })
  await expect(
    first.answer('Which name?', { optionIds: [], other: 'Fern' }, { afterCommit: first.quit })
  ).rejects.toThrow('no longer waiting')
  expect(first.replies()).toEqual([])

  const second = await chat.launch()
  second.send(turnEnd)
  await second.drained()
  expect(chat.questionStates()).toEqual(['resolved', 'resolved'])
  await expect(second.quit()).resolves.toBe(true)
  expect(second.replies()).toEqual([FULL_REPLY])
})
