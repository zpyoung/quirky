import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk'
import type { PipedChildProcess } from '@quirky/process-host/process-spec'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { isProviderRecord } from '../provider-process/provider-json-record'

const MAX_PENDING_RECORDS = 4096
const MAX_PENDING_BYTES = 32 * 1024 * 1024

type InputCallback = (error?: Error | null) => void
type InputBinding =
  | { kind: 'direct'; stdin: Writable }
  | { kind: 'relay'; write: (text: string) => Promise<void> }

class DeferredStdin extends Writable {
  private binding: InputBinding | undefined
  private start: (() => void) | undefined
  private complete: InputCallback | undefined

  constructor() {
    super({ decodeStrings: false })
  }

  bind(binding: InputBinding): void {
    if (!this.destroyed) {
      this.binding = binding
      this.start?.()
    }
  }

  private submit(
    run: (binding: InputBinding, done: InputCallback) => void,
    done: InputCallback
  ): void {
    const complete: InputCallback = (error) => {
      if (this.complete === complete) {
        this.complete = undefined
        done(error)
      }
    }
    const start = (): void => {
      this.start = undefined
      if (this.binding) {
        run(this.binding, complete)
      }
    }
    // Writable serializes operations while the current callback is outstanding.
    this.complete = complete
    if (this.binding) {
      start()
    } else {
      this.start = start
    }
  }

  override _write(chunk: string | Buffer, encoding: BufferEncoding, callback: InputCallback): void {
    this.submit((binding, done) => {
      if (binding.kind === 'direct') {
        binding.stdin.write(chunk, encoding, done)
      } else {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
        void (async () => binding.write(text))().then(
          () => done(),
          (error: unknown) => done(error instanceof Error ? error : new Error(String(error)))
        )
      }
    }, callback)
  }

  override _final(callback: InputCallback): void {
    this.submit((binding, done) => {
      if (binding.kind === 'direct') {
        binding.stdin.end(done)
      } else {
        done()
      }
    }, callback)
  }

  override _destroy(error: Error | null, callback: InputCallback): void {
    this.binding = undefined
    this.start = undefined
    this.complete?.(error ?? new Error('Claude SDK input closed'))
    callback(error)
  }
}

class ObservedStdout extends PassThrough {
  constructor(private readonly onRead: (bytes: number) => void) {
    super()
  }

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    const delivered = super.emit(event, ...args)
    // Observe the reader without adding a listener that would start stdout flowing on its own.
    if (event === 'data' && delivered) {
      const chunk = args[0]
      if (Buffer.isBuffer(chunk)) {
        this.onRead(chunk.length)
      } else if (typeof chunk === 'string') {
        this.onRead(Buffer.byteLength(chunk))
      }
    }
    return delivered
  }
}

type PendingRecord = { end: number; uuid: string | null; takenOnRead: boolean; handled: boolean }

function isSdkOnly(message: Record<string, unknown>): boolean {
  switch (message.type) {
    case 'control_response':
      return isProviderRecord(message.response) && typeof message.response.request_id === 'string'
    case 'control_request':
      // The daemon holds unanswered requests separately from the stdout spool.
      return typeof message.request_id === 'string' && isProviderRecord(message.request)
    case 'control_cancel_request':
      return typeof message.request_id === 'string'
    case 'keep_alive':
      return true
    case 'transcript_mirror':
      return typeof message.filePath === 'string' && Array.isArray(message.entries)
    case 'system':
      return message.subtype === 'session_state_changed' && message.sdk_host_only === true
    default:
      return false
  }
}

function pendingRecord(line: string, end: number): PendingRecord {
  let message: unknown
  try {
    message = JSON.parse(line)
  } catch {
    // A nonblank frame the SDK might skip must still hold the spool cursor.
    return { end, uuid: null, takenOnRead: /^\s*$/.test(line), handled: false }
  }
  if (!isProviderRecord(message)) {
    return { end, uuid: null, takenOnRead: false, handled: false }
  }
  const takenOnRead = isSdkOnly(message)
  const uuid =
    !takenOnRead && typeof message.uuid === 'string' && message.uuid.length <= 128
      ? message.uuid
      : null
  return { end, uuid, takenOnRead, handled: false }
}

export type ClaudeRelaySdkChild = {
  spawned: SpawnedProcess
  bindDirect(child: PipedChildProcess): void
  bindRelay(write: (text: string) => Promise<void>): void
  data(seq: number, line: string): void
  handled(message: Record<string, unknown>): void
  exited(code: number | null, signal: NodeJS.Signals | null): void
  fail(error: Error): void
  release(): void
}

export function createClaudeRelaySdkChild(onTaken: (seq: number) => void): ClaudeRelaySdkChild {
  const events = new EventEmitter()
  const stdin = new DeferredStdin()
  let direct: PipedChildProcess | undefined
  let relayBound = false
  let released = false
  let failed = false
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
  let lastSeq = 0
  let takenSeq = 0
  let receivedBytes = 0
  let readBytes = 0
  let takenBytes = 0
  const pending = new Map<number, PendingRecord>()
  const byUuid = new Map<string, PendingRecord | null>()

  const clearPending = (): void => {
    pending.clear()
    byUuid.clear()
  }

  const advance = (): void => {
    const before = takenSeq
    for (let record = pending.get(takenSeq + 1); record; record = pending.get(takenSeq + 1)) {
      if (record.end > readBytes || (!record.handled && !record.takenOnRead)) {
        break
      }
      pending.delete(++takenSeq)
      if (record.uuid !== null && byUuid.get(record.uuid) === record) {
        byUuid.delete(record.uuid)
      }
      takenBytes = record.end
    }
    if (takenSeq !== before) {
      onTaken(takenSeq)
    }
  }
  const stdout = new ObservedStdout((bytes) => {
    if (!direct) {
      readBytes += bytes
      advance()
    }
  })
  const publishExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (!exit && !released) {
      exit = { code, signal }
      events.emit('exit', code, signal)
    }
  }
  const publishError = (error: Error): void => {
    events.emit('error', error)
  }
  const inputError = (error: Error): void => {
    stdin.destroy(error)
  }
  const fail = (error: Error): void => {
    if (!failed && !released) {
      failed = true
      clearPending()
      stdin.destroy(error)
      stdout.destroy()
      publishError(error)
    }
  }
  // A fault can arrive before the SDK subscribes; stream errors still reach write callbacks.
  events.on('error', () => {})
  stdout.on('error', () => {})
  stdin.on('error', (error) => {
    if (relayBound && !exit) {
      fail(error)
    }
  })

  const spawned: SpawnedProcess = {
    stdin,
    stdout,
    on: events.on.bind(events),
    once: events.once.bind(events),
    off: events.off.bind(events),
    get killed() {
      return direct?.killed ?? false
    },
    get exitCode() {
      return exit?.code ?? null
    },
    get signalCode() {
      return exit?.signal ?? null
    },
    kill(signal: NodeJS.Signals): boolean {
      return !released && (direct?.kill(signal) ?? false)
    }
  }

  return {
    spawned,
    bindDirect(child) {
      if (direct || relayBound || released || failed || exit) {
        return
      }
      direct = child
      child.on('error', publishError)
      child.once('exit', publishExit)
      child.stdin.on('error', inputError)
      child.stdout.on('error', fail)
      child.stdout.pipe(stdout)
      stdin.bind({ kind: 'direct', stdin: child.stdin })
      if (child.exitCode !== null || child.signalCode !== null) {
        publishExit(child.exitCode, child.signalCode)
      }
    },
    bindRelay(write) {
      if (!direct && !relayBound && !released && !failed && !exit) {
        relayBound = true
        stdin.bind({ kind: 'relay', write })
      }
    },
    data(seq, line) {
      if (direct || released || failed || exit) {
        return
      }
      if (seq !== lastSeq + 1) {
        fail(new Error('Claude SDK relay stdout sequence is not contiguous'))
        return
      }
      const end = receivedBytes + Buffer.byteLength(line) + 1
      if (pending.size >= MAX_PENDING_RECORDS || end - takenBytes > MAX_PENDING_BYTES) {
        fail(new Error('Claude SDK relay stdout exceeded the reader buffer'))
        return
      }
      lastSeq = seq
      receivedBytes = end
      const record = pendingRecord(line, end)
      pending.set(seq, record)
      if (record.uuid !== null) {
        // Two outstanding frames with one id cannot be matched safely.
        byUuid.set(record.uuid, byUuid.has(record.uuid) ? null : record)
      }
      stdout.write(`${line}\n`)
    },
    handled(message) {
      const record = typeof message.uuid === 'string' ? byUuid.get(message.uuid) : undefined
      if (record && !record.handled && record.end <= readBytes) {
        record.handled = true
        advance()
      }
    },
    exited(code, signal) {
      if (exit || released) {
        return
      }
      publishExit(code, signal)
      if (!direct && !released && !failed) {
        stdin.destroy(new Error('Claude SDK relay child exited'))
        stdout.end()
      }
    },
    fail,
    release() {
      if (released) {
        return
      }
      released = true
      clearPending()
      direct?.off('error', publishError)
      direct?.off('exit', publishExit)
      direct?.stdin.off('error', inputError)
      direct?.stdout.off('error', fail)
      direct?.stdout.unpipe(stdout)
      direct = undefined
      const error = new Error('Claude SDK relay streams released')
      stdin.destroy(error)
      stdout.destroy(error)
    }
  }
}
