import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  AgentDataValue,
  AgentJournalAgentDataItem
} from '../../../shared/agent-session-agent-data'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import type { AgentSessionSubscribeEvent } from '../../../shared/agent-session-wire'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../shared/mobile-bridge-frame-bytes'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { readAgentSessionHistory } from './agent-session-history-page'
import { jsonBytes } from './json-string-shortening'
import { readStructuredAgentSessionHistoryResult } from './structured-agent-session-history-result'
import { AgentSessionSubscribers } from './structured-agent-session-subscribers'

const SESSION = 'session-agent-data'
const journals = createTrackedJournalOpener()
let root: string
let journal: AgentSessionJournal
let clock = 1_000

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-agent-data-'))
  clock = 1_000
  journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory: root,
    now: () => (clock += 1)
  })
})

afterEach(async () => {
  await journals.closeAll()
  await rm(root, { recursive: true, force: true })
})

const WRITE = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }

function dataRow(key: string): AgentJournalItemIdentity {
  return { provider: 'legacy', agent: 'pi', sessionId: SESSION, recordId: `agent-data:${key}` }
}

function payload(text: string) {
  return { head: text, byteLength: Buffer.byteLength(text), digest: text, truncated: false }
}

function publishData(
  key: string,
  text: string,
  extra: Partial<Pick<AgentJournalAgentDataItem, 'removed'>> & { format?: string } = {}
) {
  const body = { kind: 'agent-data' as const, key, format: 'text' as const, payload: payload(text) }
  // A newer host's format is not in this build's union, though the journal keeps it.
  return journal.appendItem(dataRow(key), Object.assign(body, extra), WRITE)
}

function message(ordinal: number) {
  return journal.appendItem(
    { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `message-${ordinal}` }] },
    WRITE
  )
}

function history(request: { direction: 'tail' | 'before' | 'after'; limit?: number }) {
  const cursor =
    request.direction === 'tail'
      ? undefined
      : { epoch: journal.epoch, sequence: request.direction === 'after' ? 0 : 1_000 }
  return readStructuredAgentSessionHistoryResult({
    journal,
    record: null,
    request: { sessionId: SESSION, ...request, ...(cursor ? { cursor } : {}) }
  })
}

function heads(values: readonly AgentDataValue[] | undefined) {
  return values?.map(({ key, payload }) => [key, payload.head])
}

function kinds(items: readonly { body: { kind: string } }[]) {
  return items.map((item) => item.body.kind)
}

/** What a client holds after applying every frame in order. */
function held(events: readonly AgentSessionSubscribeEvent[]): Record<string, string> {
  const values = new Map<string, string>()
  const set = (next: readonly AgentDataValue[]) =>
    next.forEach((value) => values.set(value.key, value.payload.head))
  for (const event of events) {
    if (event.type === 'end') {
      continue
    }
    if (event.agentData) {
      values.clear()
      set(event.agentData)
    }
    if (event.agentDataChange) {
      set(event.agentDataChange.set)
      event.agentDataChange.removed.forEach((key) => values.delete(key))
    }
  }
  return Object.fromEntries(values)
}

function frameItems(event: AgentSessionSubscribeEvent) {
  return event.type === 'end' ? [] : event.type === 'batch' ? event.batch.items : event.page.items
}

function subscribe(
  options: {
    readsAgentData?: boolean
    boundedFrames?: boolean
    cursor?: { epoch: string; sequence: number }
  } = { readsAgentData: true }
) {
  const events: AgentSessionSubscribeEvent[] = []
  const subscribers = new AgentSessionSubscribers()
  subscribers.open({
    id: 'reader',
    sessionId: SESSION,
    journal,
    fence: 1,
    emit: (event) => events.push(event),
    ...options
  })
  return {
    events,
    /** The frames one publish of what was just written sends. */
    publish: (): AgentSessionSubscribeEvent[] => {
      const from = events.length
      subscribers.publish(SESSION, journal)
      return events.slice(from)
    }
  }
}

describe('agent data beside history pages', () => {
  it('leaves the rows out of every page and its count, and sends the current values', async () => {
    await publishData('status:todo', '1 of 5 done')
    await message(1)
    await message(2)
    await publishData('status:todo', '2 of 5 done')
    await publishData('widget:gone', 'x')
    await publishData('widget:gone', '', { removed: true })
    await publishData('chart:new', 'x', { format: 'chart' })
    await message(3)

    const tail = history({ direction: 'tail', limit: 2 })
    expect(kinds(tail.page.items)).toEqual(['message', 'message'])
    expect(tail.page.hasOlder).toBe(true)
    expect(heads(tail.page.agentData)).toEqual([['status:todo', '2 of 5 done']])
    expect(tail.page.agentData?.[0]).toMatchObject({
      format: 'text',
      itemId: expect.any(String),
      updatedAt: expect.any(Number)
    })

    const whole = history({ direction: 'tail', limit: 3 })
    expect(whole.page.items).toHaveLength(3)
    expect(whole.page.hasOlder).toBe(false)

    for (const direction of ['before', 'after'] as const) {
      const page = history({ direction }).page
      expect(kinds(page.items)).toEqual(['message', 'message', 'message'])
      expect(heads(page.agentData)).toEqual([['status:todo', '2 of 5 done']])
    }
  })

  it('keeps the values off the page itself, which a subscription frame carries', async () => {
    await publishData('status:todo', '1 of 5 done')
    const result = readAgentSessionHistory(journal, { sessionId: SESSION, direction: 'tail' })
    expect(result.page.agentData).toBeUndefined()
    expect(result.page.items).toEqual([])
  })
})

describe('agent data on a subscription', () => {
  it('sends every value first, then only what changed', async () => {
    await publishData('a', 'one')
    const reader = subscribe()
    expect(reader.events[0]).toMatchObject({ type: 'snapshot' })
    expect(held(reader.events)).toEqual({ a: 'one' })
    expect(reader.events.flatMap(frameItems)).toEqual([])

    await publishData('a', 'two')
    await publishData('b', 'new')
    const changed = reader.publish()
    expect(changed).toHaveLength(1)
    expect(changed[0]).not.toHaveProperty('agentData')
    expect(changed[0]).toMatchObject({
      type: 'batch',
      batch: { cursor: journal.cursor(), items: [] },
      agentDataChange: { removed: [] }
    })
    expect(held(reader.events)).toEqual({ a: 'two', b: 'new' })

    await message(1)
    const quiet = reader.publish()
    expect(quiet.flatMap(frameItems)).toHaveLength(1)
    expect(quiet[0]).not.toHaveProperty('agentData')
    expect(quiet[0]).not.toHaveProperty('agentDataChange')

    await publishData('a', '', { removed: true })
    await journal.appendTombstone(dataRow('b'), { fence: 1 })
    expect(reader.publish()[0]).toMatchObject({
      agentDataChange: { set: [], removed: ['a', 'b'] }
    })
  })

  it('sends a client resuming from its cursor every value again', async () => {
    await publishData('a', 'one')
    const reader = subscribe({ readsAgentData: true, cursor: journal.cursor() })
    expect(held(reader.events)).toEqual({ a: 'one' })
    expect(reader.events[0]).toHaveProperty('agentData')
  })

  it('sends a client that cannot read them neither field and none of the rows', async () => {
    await publishData('a', 'one')
    const reader = subscribe({})
    await publishData('a', 'two')
    reader.publish()
    for (const event of reader.events) {
      expect(event).not.toHaveProperty('agentData')
      expect(event).not.toHaveProperty('agentDataChange')
      expect(frameItems(event)).toEqual([])
    }
  })

  it('splits a full store over frames a phone can take', async () => {
    const keys = Array.from({ length: 64 }, (_, index) => `tool:${index}`)
    const wide = (mark: string) => mark + '\u0001'.repeat(16 * 1024 - 1)
    for (const key of keys) {
      await publishData(key, wide('a'))
    }
    const reader = subscribe({ readsAgentData: true, boundedFrames: true })
    for (const key of keys) {
      await publishData(key, wide('b'))
    }
    reader.publish()

    expect(reader.events.length).toBeGreaterThan(2)
    for (const event of reader.events) {
      expect(jsonBytes(event)).toBeLessThanOrEqual(MOBILE_BRIDGE_MAX_FRAME_BYTES)
    }
    expect(held(reader.events)).toEqual(Object.fromEntries(keys.map((key) => [key, wide('b')])))
  })
})
