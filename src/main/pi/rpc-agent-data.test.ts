import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../shared/agent-session-journal-types'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { PI_RPC_AGENT_DATA_WINDOW_MS, PiRpcAgentData } from './rpc-agent-data'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function harness(journal: AgentJournalItemBody[] = []) {
  const events: ProviderTimelineEvent[] = []
  const diagnostic = vi.fn()
  const rows = journal.map((body, index) => ({
    itemId: `row-${index}`,
    revision: 1,
    sequence: index,
    observedAt: index,
    body
  }))
  const data = new PiRpcAgentData({
    apply: (applied) => events.push(...applied),
    journal: () => ({
      visitItems: (visit) =>
        rows.forEach(({ itemId, sequence, body }) => visit(itemId, sequence, body)),
      item: (itemId) => rows.find((row) => row.itemId === itemId) ?? null
    }),
    diagnostic
  })
  const written = () =>
    events.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'agent-data' ? [event.body] : []
    )
  const status = (statusKey: string, statusText?: string) =>
    data.decoration({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey,
      ...(statusText === undefined ? {} : { statusText })
    })
  const tool = (toolCallId: string, details: unknown) =>
    data.tool({
      type: 'tool_execution_end',
      toolCallId,
      toolName: 'probe',
      result: { content: [], details }
    })
  return { data, events, written, status, tool, diagnostic }
}

const saved = (key: string, head = 'x'): AgentJournalItemBody => ({
  kind: 'agent-data',
  key,
  format: 'text',
  payload: { head, byteLength: head.length, digest: 'd', truncated: false }
})

describe('Pi agent data', () => {
  it('writes one value a key each window, always the last', () => {
    const h = harness()
    h.status('todo', '1 of 5 done')
    h.status('todo', '2 of 5 done')
    expect(h.events).toEqual([])
    vi.advanceTimersByTime(PI_RPC_AGENT_DATA_WINDOW_MS)
    expect(h.written().map((body) => body.payload.head)).toEqual(['2 of 5 done'])
    expect(h.events[0]).toMatchObject({ item: 'agent-data:status:todo', scope: 'conversation' })
  })

  it('removes a value an empty or missing text clears, and writes nothing for one never held', () => {
    const h = harness([saved('status:todo')])
    h.status('todo', '')
    h.status('unknown')
    h.data.flush()
    expect(h.written()).toEqual([expect.objectContaining({ key: 'status:todo', removed: true })])
  })

  it('cuts a value past the limit and marks it', () => {
    const h = harness()
    h.tool('c1', { log: 'x'.repeat(40_000) })
    h.data.flush()
    const [body] = h.written()
    expect(body?.payload.truncated).toBe(true)
    expect(Buffer.byteLength(body?.payload.head ?? '')).toBe(16 * 1024)
  })

  it('drops the oldest tool value first at the key limit, counting what the journal holds', () => {
    const rows = [
      saved('status:first'),
      saved('tool:old'),
      ...Array.from({ length: 254 }, (_, index) => saved(`status:${index}`))
    ]
    const h = harness(rows)
    h.status('new', 'value')
    h.data.flush()
    expect(h.written().map((body) => [body.key, body.removed])).toEqual([
      ['tool:old', true],
      ['status:new', undefined]
    ])
  })

  it('stays within a mebibyte a session', () => {
    const big = 'x'.repeat(16 * 1024)
    const rows = Array.from({ length: 61 }, (_, index) => saved(`tool:${index}`, big))
    const h = harness(rows)
    h.status('new', 'value')
    h.data.flush()
    expect(h.written().map((body) => body.key)).toEqual(['tool:0', 'status:new'])
  })

  it('counts the session limit as the values are sent, escapes included', () => {
    const h = harness()
    for (let index = 0; index < 20; index += 1) {
      h.status(`${index}`, '\u0001'.repeat(16 * 1024))
    }
    h.data.flush()
    const live = new Map(h.written().map((body) => [body.key, body]))
    const sent = [...live.values()].filter((body) => !body.removed)
    expect(sent.length).toBeGreaterThan(0)
    expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThanOrEqual(1024 * 1024)
  })

  it('holds no more than the session limits while it waits to write, and says so once', () => {
    const h = harness()
    h.tool('c1', { done: true })
    for (let index = 0; index < 512; index += 1) {
      h.status(`${index}`, 'x'.repeat(40_000))
    }
    h.data.flush()
    const written = h.written()
    expect(written.every((body) => !body.removed)).toBe(true)
    expect(written.map((body) => body.key)).not.toContain('tool:c1')
    expect(written.at(-1)?.key).toBe('status:511')
    expect(Buffer.byteLength(JSON.stringify(written))).toBeLessThanOrEqual(1024 * 1024)
    expect(h.diagnostic).toHaveBeenCalledTimes(1)
  })

  it('removes a written value whose newer one found no room', () => {
    const h = harness([saved('status:old')])
    h.status('old', 'newer')
    for (let index = 0; index < 256; index += 1) {
      h.status(`${index}`, 'value')
    }
    h.data.flush()
    expect(h.written()[0]).toMatchObject({ key: 'status:old', removed: true })
    expect(h.written()).toHaveLength(257)
  })

  it('holds no removal for a key that was never written', () => {
    const h = harness()
    for (let index = 0; index < 1024; index += 1) {
      h.status(`${index}`, '')
    }
    h.status('kept', 'value')
    h.data.flush()
    expect(h.written().map((body) => body.key)).toEqual(['status:kept'])
    expect(h.diagnostic).not.toHaveBeenCalled()
  })

  it('keeps a long tool call id distinct within the key limit', () => {
    const h = harness()
    h.tool(`call_${'a'.repeat(200)}1`, { done: true })
    h.tool(`call_${'a'.repeat(200)}2`, { done: true })
    h.data.flush()
    const keys = h.written().map((body) => body.key)
    expect(new Set(keys).size).toBe(2)
    expect(keys.every((key) => key.length <= 128)).toBe(true)
  })

  it('drops malformed extension data with a diagnostic', () => {
    const h = harness()
    h.data.decoration({ type: 'extension_ui_request', method: 'setStatus', statusKey: 7 })
    h.data.customMessage({ role: 'custom', content: 'no type' })
    h.data.flush()
    expect(h.events).toEqual([])
    expect(h.diagnostic).toHaveBeenCalledTimes(2)
  })
})
