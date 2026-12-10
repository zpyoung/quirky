import { classifyJsonRpcPrefix } from '../../shared/json-rpc-record-prefix'
import type { ProviderRelayAttachResult } from '../daemon/daemon-provider-relay-protocol'
import { isProviderRecord } from '../provider-process/provider-json-record'
import { PROVIDER_RECORD_MAX_LINE_BYTES } from '../provider-process/provider-record-reader'
import type { CodexTransportRecords } from './codex-app-server-transport'
import { CodexRelayStreams } from './codex-relay-streams'

const MAX_BUFFERED_BYTES = 2 * PROVIDER_RECORD_MAX_LINE_BYTES
const RECORDS_PER_DRAIN = 128

type Line = { seq: number; pending: boolean; text: string | undefined; bytes: number }

export function parseCodexRelayLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** Orders preamble/replay/live records while still letting fresh startup RPC answers pass. */
export class CodexRelayReplay {
  private readonly streams = new CodexRelayStreams()
  private records: (Line | undefined)[] = []
  private head = 0
  private bufferedBytes = 0
  private attach: ProviderRelayAttachResult | undefined
  private startup:
    | { remaining: number; resolve: () => void; reject: (error: Error) => void }
    | undefined
  private deliveryScheduled: ReturnType<typeof setImmediate> | undefined
  private draining = false
  private stopped = false
  released = false
  paused = false

  constructor(
    private readonly deps: {
      dispatch: () => CodexTransportRecords
      suspended: () => boolean
      consumed: (seq: number) => void
      progressed: (empty: boolean) => void
      overflow: () => void
    }
  ) {}

  get keepFrom(): number | undefined {
    return this.streams.keepFrom
  }

  attached(attach: ProviderRelayAttachResult): void {
    this.attach = attach
    this.streams.truncated = attach.truncatedThrough !== undefined
    // Preamble requests can be older than the spool cursor. Merge them by original sequence.
    if (attach.pending.length > 0) {
      this.records.sort(
        (a, b) => (a?.seq ?? 0) - (b?.seq ?? 0) || Number(b?.pending) - Number(a?.pending)
      )
    }
  }

  stop(): void {
    this.stopped = true
    clearImmediate(this.deliveryScheduled)
    this.startup?.reject(new Error('Codex relay disconnected before replay finished'))
    this.startup = undefined
    this.records = []
  }

  release(): Promise<void> {
    if (this.stopped) {
      return Promise.reject(new Error('Codex relay disconnected before replay finished'))
    }
    this.released = true
    const remaining = this.records.length - this.head
    if (remaining === 0) {
      this.drain()
      return Promise.resolve()
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    this.startup = { remaining, resolve, reject }
    this.drain()
    return promise
  }

  receive(seq: number, text: string, pending: boolean): void {
    if (this.stopped) {
      return
    }
    const entry: Line = { seq, text, pending, bytes: Buffer.byteLength(text) }
    if (this.attach && !this.released && !pending && seq > this.attach.replayThroughSeq) {
      // The id may appear after a large result. The prefix is only a fast negative test.
      const prefix = classifyJsonRpcPrefix(text.slice(0, 4096))
      if (prefix.kind !== 'notification' && prefix.kind !== 'server-request') {
        const floor = this.attach.maxClientRequestId ?? 0
        const oversized = entry.bytes > PROVIDER_RECORD_MAX_LINE_BYTES
        const value = oversized ? undefined : parseCodexRelayLine(text)
        if (
          (isProviderRecord(value) &&
            typeof value.method !== 'string' &&
            typeof value.id === 'number' &&
            value.id > floor) ||
          (oversized && prefix.kind === 'response' && prefix.id > floor)
        ) {
          this.dispatch(entry, value)
          entry.text = undefined
          entry.bytes = 0
        }
      }
    }
    if (
      this.bufferedBytes + entry.bytes + (this.records.length - this.head + 1) * 64 >
      MAX_BUFFERED_BYTES
    ) {
      this.deps.overflow()
      return
    }
    this.bufferedBytes += entry.bytes
    this.records.push(entry)
    this.drain()
  }

  drain(): void {
    if (this.draining || this.deliveryScheduled || this.blocked || !this.released) {
      return
    }
    this.draining = true
    try {
      let remaining = RECORDS_PER_DRAIN
      while (!this.blocked && this.head < this.records.length && remaining-- > 0) {
        const next = this.records[this.head]
        this.records[this.head++] = undefined
        if (!next) {
          continue
        }
        this.bufferedBytes -= next.bytes
        this.dispatch(next)
        if (!next.pending) {
          this.deps.consumed(next.seq)
        }
        if (this.startup && --this.startup.remaining === 0) {
          this.startup.resolve()
          this.startup = undefined
        }
      }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      this.startup?.reject(failure)
      this.startup = undefined
      this.deps.dispatch().failed(failure, true)
    } finally {
      this.draining = false
    }
    const empty = this.head === this.records.length
    if (empty) {
      this.head = 0
      this.records.length = 0
    } else if (!this.blocked) {
      if (this.head >= 4096 && this.head * 2 >= this.records.length) {
        this.records = this.records.slice(this.head)
        this.head = 0
      }
      this.deliveryScheduled = setImmediate(() => {
        this.deliveryScheduled = undefined
        this.drain()
      })
    }
    this.deps.progressed(empty && !this.blocked)
  }

  private get blocked(): boolean {
    return this.stopped || this.paused || this.deps.suspended()
  }

  private dispatch(line: Line, value?: unknown): void {
    if (line.text === undefined) {
      return
    }
    const records = this.deps.dispatch()
    const replayed = !line.pending && line.seq <= (this.attach?.replayThroughSeq ?? 0)
    if (line.bytes > PROVIDER_RECORD_MAX_LINE_BYTES) {
      const prefix = line.text.slice(0, 16 * 1024)
      if (!replayed || classifyJsonRpcPrefix(prefix).kind !== 'server-request') {
        records.rejected({
          kind: 'line-too-long',
          prefix,
          observedBytes: line.bytes,
          maxLineBytes: PROVIDER_RECORD_MAX_LINE_BYTES
        })
      }
      return
    }
    if (!/\S/.test(line.text)) {
      return
    }
    const text = line.text
    const parsed = value ?? parseCodexRelayLine(text)
    if (
      isProviderRecord(parsed) &&
      typeof parsed.method === 'string' &&
      typeof parsed.id !== 'string' &&
      typeof parsed.id !== 'number'
    ) {
      this.streams.dispatch(parsed, line.seq, (message) => records.record(message, text, replayed))
    } else {
      records.record(parsed, text, replayed)
    }
  }
}
