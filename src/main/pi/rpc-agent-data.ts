// The keyed values a Pi agent's extensions publish, written to the journal as `agent-data` rows:
// one row a key, at most one write a key each window, within the session's limits.

import { z } from 'zod'
import {
  AGENT_DATA_KEY_MAX_LENGTH,
  AGENT_DATA_SESSION_KEY_LIMIT,
  AGENT_DATA_SESSION_MAX_BYTES,
  AGENT_DATA_VALUE_MAX_BYTES,
  type AgentDataFormat,
  type AgentJournalAgentDataItem
} from '../../shared/agent-session-agent-data'
import type { AgentJournalItemBody } from '../../shared/agent-session-journal-types'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import {
  boundPayload,
  digestPayload
} from '../native-chat/agent-session-journal/journal-payload-bounds'
import type { AgentSessionJournal } from '../native-chat/agent-session-journal/journal-store'
import { jsonBytes } from '../native-chat/agent-session-wire/json-string-shortening'
import { readAgentDataRows } from '../native-chat/agent-session-wire/structured-agent-session-agent-data'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcContentSchema, piRpcToolEventSchema } from './rpc-protocol'

export const PI_RPC_AGENT_DATA_WINDOW_MS = 250

// room for the `itemId` and `updatedAt` a client is sent with each value, unknown at admission
const SENT_ROW_FIELDS_BYTES = 768

const statusSchema = z.object({ statusKey: z.string().min(1), statusText: z.string().optional() })
const widgetSchema = z.object({
  widgetKey: z.string().min(1),
  widgetLines: z.array(z.string()).optional()
})
const noticeSchema = z.object({ message: z.string(), notifyType: z.string().optional() })
const customMessageSchema = z.object({
  customType: z.string().min(1),
  content: z.union([z.string(), z.array(piRpcContentSchema)]),
  details: z.unknown().optional()
})
const resultSchema = z.object({ details: z.unknown() })

type Value = { format: AgentDataFormat; value: unknown }
type Held = { format: AgentDataFormat; bytes: number }
type Owed = { body: AgentJournalAgentDataItem; bytes: number }
type Journal = Pick<AgentSessionJournal, 'visitItems' | 'item'>

export type PiRpcAgentDataDeps = {
  apply: (events: ProviderTimelineEvent[]) => void
  /** Null until the chat's journal is bound. */
  journal: () => Journal | null
  diagnostic: (message: string) => void
}

/** What one value adds to a history reply, which the session's byte limit counts. */
function sentBytes({ key, format, payload }: AgentJournalAgentDataItem): number {
  return jsonBytes({ key, format, payload }) + SENT_ROW_FIELDS_BYTES
}

/** A key too long for the journal keeps a readable head and stays distinct by digest. */
function boundKey(key: string): string {
  if (key.length <= AGENT_DATA_KEY_MAX_LENGTH) {
    return key
  }
  const suffix = `#${digestPayload(key).slice(0, 24)}`
  return `${key.slice(0, AGENT_DATA_KEY_MAX_LENGTH - suffix.length)}${suffix}`
}

export class PiRpcAgentData {
  /** Writes owed this window, last value only and already cut; null removes the key. */
  private readonly pending = new Map<string, Owed | null>()
  private pendingValues = 0
  private pendingBytes = 0
  private reportedFull = false
  /** Live keys in the order the journal first held them. */
  private readonly held = new Map<string, Held>()
  private heldBytes = 0
  private seeded = false
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly deps: PiRpcAgentDataDeps) {}

  /** A fire-and-forget extension UI request; other methods are not data. */
  decoration(frame: JsonlRpcRecord): void {
    if (frame.method === 'setStatus') {
      const status = this.parse(statusSchema, frame, 'setStatus')
      if (status) {
        const key = `status:${status.statusKey}`
        this.put(key, status.statusText ? { format: 'text', value: status.statusText } : null)
      }
    } else if (frame.method === 'setWidget') {
      const widget = this.parse(widgetSchema, frame, 'setWidget')
      if (widget) {
        const lines = widget.widgetLines
        const key = `widget:${widget.widgetKey}`
        this.put(key, lines ? { format: 'lines', value: lines.join('\n') } : null)
      }
    } else if (frame.method === 'notify') {
      const notice = this.parse(noticeSchema, frame, 'notify')
      if (notice) {
        const value = { message: notice.message, type: notice.notifyType ?? 'info' }
        this.put('notice:latest', { format: 'json', value })
      }
    }
  }

  tool(frame: JsonlRpcRecord): void {
    const event = piRpcToolEventSchema.safeParse(frame)
    const result = resultSchema.safeParse(event.data?.result ?? event.data?.partialResult)
    if (event.success && result.success && result.data.details != null) {
      this.put(`tool:${event.data.toolCallId}`, { format: 'json', value: result.data.details })
    }
  }

  customMessage(message: unknown): void {
    const custom = this.parse(customMessageSchema, message, 'custom message')
    if (custom) {
      this.put(`message:${custom.customType}:latest`, {
        format: 'json',
        value: { content: custom.content, details: custom.details }
      })
    }
  }

  /** Publishes one host-owned value beside the transcript, under the same session limits. */
  hostJson(key: string, value: unknown): void {
    this.put(key, value === null ? null : { format: 'json', value })
  }

  /** Writes every value owed now, ahead of a turn's end or the lane's seal. */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.pending.size === 0) {
      return
    }
    this.seed()
    const events: ProviderTimelineEvent[] = []
    for (const [key, next] of this.pending) {
      if (next) {
        this.write(key, next, events)
      } else {
        this.remove(key, events)
      }
    }
    this.clearPending()
    for (const event of events) {
      this.deps.apply([event])
    }
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.clearPending()
  }

  private parse<T>(schema: z.ZodType<T>, value: unknown, source: string): T | null {
    const parsed = schema.safeParse(value)
    if (!parsed.success) {
      this.deps.diagnostic(`Dropped a malformed ${source} from an extension`)
      return null
    }
    return parsed.data
  }

  private put(rawKey: string, value: Value | null): void {
    const key = boundKey(rawKey)
    const next = value && this.owed(key, value)
    if (value && !next) {
      return
    }
    const previous = this.pending.get(key)
    if (previous) {
      this.pendingValues -= 1
      this.pendingBytes -= previous.bytes
    }
    if (next) {
      this.pending.set(key, next)
      this.pendingValues += 1
      this.pendingBytes += next.bytes
      this.makeRoom(key)
    } else {
      this.seed()
      // Only a written key needs removing; with no journal yet, the key limit bounds the guesses.
      const full = this.seeded || this.pending.size >= AGENT_DATA_SESSION_KEY_LIMIT
      if (full && !this.held.has(key)) {
        this.pending.delete(key)
      } else {
        this.pending.set(key, null)
      }
    }
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), PI_RPC_AGENT_DATA_WINDOW_MS)
      this.timer.unref?.()
    }
  }

  private owed(key: string, { format, value }: Value): Owed | null {
    let text: string
    try {
      text = format === 'json' ? JSON.stringify(value) : String(value)
    } catch {
      this.deps.diagnostic('Dropped an extension value that could not be serialized')
      return null
    }
    const payload = boundPayload(text, { inlineHeadBytes: AGENT_DATA_VALUE_MAX_BYTES })
    const body: AgentJournalAgentDataItem = { kind: 'agent-data', key, format, payload }
    return { body, bytes: sentBytes(body) }
  }

  /** Holds the owed values to the session's limits, dropping in the order a write would. */
  private makeRoom(newest: string): void {
    while (
      this.pendingValues > AGENT_DATA_SESSION_KEY_LIMIT ||
      this.pendingBytes > AGENT_DATA_SESSION_MAX_BYTES
    ) {
      let victim: [string, Owed] | undefined
      for (const [key, owed] of this.pending) {
        if (owed && key !== newest && (!victim || key.startsWith('tool:'))) {
          victim = [key, owed]
          if (key.startsWith('tool:')) {
            break
          }
        }
      }
      if (!victim) {
        return
      }
      const [key, owed] = victim
      this.pendingValues -= 1
      this.pendingBytes -= owed.bytes
      this.seed()
      // A written key loses its old value too, so no reader takes it for the latest.
      if (this.held.has(key)) {
        this.pending.set(key, null)
      } else {
        this.pending.delete(key)
      }
      if (!this.reportedFull) {
        this.reportedFull = true
        this.deps.diagnostic('Dropped extension values past the session limit')
      }
    }
  }

  private clearPending(): void {
    this.pending.clear()
    this.pendingValues = 0
    this.pendingBytes = 0
  }

  private seed(): void {
    const journal = this.seeded ? null : this.deps.journal()
    if (!journal) {
      return
    }
    this.seeded = true
    for (const [key, { body }] of readAgentDataRows(journal)) {
      if (body.kind === 'agent-data' && !this.held.has(key)) {
        const bytes = sentBytes(body)
        this.held.set(key, { format: body.format, bytes })
        this.heldBytes += bytes
      }
    }
  }

  private write(key: string, { body, bytes }: Owed, events: ProviderTimelineEvent[]): void {
    for (;;) {
      const previous = this.held.get(key)
      const keys = this.held.size + (previous ? 0 : 1)
      const total = this.heldBytes - (previous?.bytes ?? 0) + bytes
      if (keys <= AGENT_DATA_SESSION_KEY_LIMIT && total <= AGENT_DATA_SESSION_MAX_BYTES) {
        break
      }
      const others = [...this.held.keys()].filter((each) => each !== key)
      const victim = others.find((each) => each.startsWith('tool:')) ?? others[0]
      if (victim === undefined) {
        break
      }
      this.remove(victim, events)
    }
    this.heldBytes += bytes - (this.held.get(key)?.bytes ?? 0)
    this.held.set(key, { format: body.format, bytes })
    events.push(this.row(key, body))
  }

  private remove(key: string, events: ProviderTimelineEvent[]): void {
    const held = this.held.get(key)
    if (!held) {
      return
    }
    this.held.delete(key)
    this.heldBytes -= held.bytes
    const payload = boundPayload('', { inlineHeadBytes: AGENT_DATA_VALUE_MAX_BYTES })
    events.push(
      this.row(key, { kind: 'agent-data', key, format: held.format, payload, removed: true })
    )
  }

  private row(
    key: string,
    body: Extract<AgentJournalItemBody, { kind: 'agent-data' }>
  ): ProviderTimelineEvent {
    return { type: 'item.update', item: `agent-data:${key}`, scope: 'conversation', body }
  }
}
