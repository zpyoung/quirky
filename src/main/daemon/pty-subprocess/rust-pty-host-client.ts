import { runProcess, spawnProcess } from '@quirky/process-host'
import type { PipedChildProcess } from '@quirky/process-host/process-spec'
import { dirname } from 'node:path'
import { UNVERIFIED_PROCESS_EXIT_CODE } from '../../../shared/terminal-exit-cause'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable,
  type WriteSettlement
} from '../../../shared/pty-write-settlement'
import {
  BUN_INTERPRETER_ENV,
  stripDaemonLaunchEnvironment,
  TERMINAL_HOST_BIN_ENV
} from '../daemon-child-environment'
import { PtyInputQueueFullError } from '../daemon-errors'
import { RustPtyHandle, rustPtyDimension } from './rust-pty-handle'
import {
  encodeCommand,
  encodeSettledWrite,
  encodeWrite,
  RustPtyFrameReader,
  SETTLED_WRITE_PREFIX_BYTES,
  WRITE_PREFIX_BYTES
} from './rust-pty-wire'
import { TERMINAL_HOST_EXECUTABLE_NAME } from './standalone-terminal-host-path'
import {
  recognizeAgentProcess,
  type RecognizedAgentProcess
} from '../../../shared/agent-process-recognition'
import {
  readNativeForegroundIdentity,
  sameNativeForegroundIdentity
} from './rust-pty-foreground-identity'

const SPAWN_TIMEOUT_MS = 10_000
const HOST_START_TIMEOUT_MS = 1_000
const BRIDGE_PROTOCOL = 'pty-bridge-v1'
const HOST_EXIT_GRACE_MS = 2_000
const MAX_QUEUED_INPUT_BYTES = 16 * 1024 * 1024
const WRITE_CHUNK_BYTES = 64 * 1024
const WRITE_RECEIPT_TIMEOUT_MS = 5_000
const MAX_PENDING_WRITE_RECEIPTS = 1_024

type SpawnOptions = {
  name: string
  cols: number
  rows: number
  cwd: string
  env: Record<string, string>
  signal?: AbortSignal
  verifyInstalledSignature?: boolean
}

type SpawnReply = { ok?: unknown; error?: unknown; payload?: unknown }

type PendingReply = {
  reply(message: SpawnReply): void
  fail(error: unknown): void
}

let sharedHost: RustPtyHostClient | undefined
let verifyingInstalledHost: Promise<void> | undefined

async function verifyInstalledTerminalHost(path: string): Promise<void> {
  // The running daemon supplies the signer identity even while an app update replaces its path.
  const signature = await runProcess({
    program: '/usr/bin/codesign',
    args: ['--display', '--verbose=4', `+${process.pid}`],
    timeoutMs: 3_000,
    maxOutputBytes: 16 * 1024
  })
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(signature.stderr)?.[1]
  if (signature.code !== 0 || signature.timedOut || signature.outputTruncated || !team) {
    throw new Error('Could not establish the packaged terminal daemon signing team')
  }
  const verified = await runProcess({
    program: '/usr/bin/codesign',
    args: [
      '--verify',
      '--strict',
      '--all-architectures',
      '-R',
      `=identifier "${TERMINAL_HOST_EXECUTABLE_NAME}" and anchor apple generic and certificate leaf[subject.OU] = "${team}"`,
      path
    ],
    timeoutMs: 3_000,
    maxOutputBytes: 16 * 1024
  })
  if (verified.code !== 0 || verified.timedOut || verified.outputTruncated) {
    throw new Error('Packaged Rust terminal host failed signing verification')
  }
}

export class RustPtyHostUnavailableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
  }
}

export async function spawnRustDaemonPty(
  path: string,
  file: string,
  args: string[],
  options: SpawnOptions
): Promise<RustPtyHandle> {
  options.signal?.throwIfAborted()
  let bridge: RustPtyHostClient
  try {
    if (!sharedHost && options.verifyInstalledSignature) {
      await (verifyingInstalledHost ??= verifyInstalledTerminalHost(path).finally(() => {
        verifyingInstalledHost = undefined
      }))
      options.signal?.throwIfAborted()
    }
    bridge = sharedHost ??= new RustPtyHostClient(path)
    await bridge.ensureReady()
    bridge.requireOpen()
  } catch (error) {
    throw new RustPtyHostUnavailableError(error)
  }
  if (options.signal?.aborted) {
    queueMicrotask(() => bridge.retireIfIdle())
    options.signal.throwIfAborted()
  }
  // After submitting spawn, a transport failure can't prove the shell never started.
  return bridge.spawn(file, args, options)
}

/** Stdio is owned by the existing durable TypeScript daemon, not by the runtime client. */
class RustPtyHostClient {
  private ready: Promise<void> | undefined
  private readonly child: PipedChildProcess
  private readonly reader = new RustPtyFrameReader()
  private readonly pending = new Map<number, PendingReply>()
  private readonly handles = new Map<number, RustPtyHandle>()
  private nextRequestId = 1
  private foregroundExitWatchRegistration = false
  private stdioWriteReceipt = false
  private pendingWriteReceipts = 0
  private state: 'open' | 'draining' | 'closed' = 'open'

  constructor(path: string) {
    const env = { ...process.env }
    stripDaemonLaunchEnvironment(env)
    const child = spawnProcess({ program: path, cwd: dirname(path), env, stdio: 'pipe' })
    this.child = child
    const fail = (error: Error): void => this.fail(error)
    child.on('error', fail)
    child.stdin.on('error', (error) => this.drain(error))
    child.stdout.on('error', fail)
    child.stderr.on('error', () => {})
    child.stderr.on('data', (chunk: Buffer) => {
      console.warn(`[quirky-terminal-host] ${chunk.toString('utf8').trimEnd()}`)
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.state === 'closed') {
        return
      }
      try {
        this.reader.feed(
          chunk,
          (message) => this.acceptJson(message),
          (ptyId, bytes, pgid) => this.handles.get(ptyId)?.acceptData(bytes, pgid)
        )
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    })
    child.stdin.on('close', () => this.drain(new Error('quirky-terminal-host input closed')))
    child.on('exit', (code, signal) => {
      this.drain(new Error(`quirky-terminal-host exited (code ${code}, signal ${signal})`))
    })
    child.stdout.on('end', () => fail(new Error('quirky-terminal-host output closed')))
    child.on('close', (code, signal) => {
      fail(new Error(`quirky-terminal-host closed (code ${code}, signal ${signal})`))
    })
  }

  ensureReady(): Promise<void> {
    return (this.ready ??= this.ping())
  }

  requireOpen(): void {
    if (this.state !== 'open') {
      throw new Error('quirky-terminal-host stopped before spawning')
    }
  }

  private ping(): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const settle = (error?: unknown): void => {
      this.pending.delete(0)
      clearTimeout(timer)
      if (error !== undefined) {
        this.retireIfIdle()
        reject(error)
      } else {
        resolve()
      }
    }
    const timer = setTimeout(
      () => settle(new Error('quirky-terminal-host did not answer its startup ping')),
      HOST_START_TIMEOUT_MS
    )
    this.pending.set(0, {
      fail: settle,
      reply: ({ ok, payload }) => {
        if (
          ok === true &&
          typeof payload === 'object' &&
          payload !== null &&
          'protocol' in payload &&
          payload.protocol === BRIDGE_PROTOCOL &&
          'pong' in payload &&
          payload.pong === true
        ) {
          this.foregroundExitWatchRegistration =
            'foregroundExitWatchRegistration' in payload &&
            payload.foregroundExitWatchRegistration === true
          this.stdioWriteReceipt =
            'stdioWriteReceiptV1' in payload && payload.stdioWriteReceiptV1 === true
          settle()
        } else {
          settle(new Error('quirky-terminal-host returned an incompatible startup reply'))
        }
      }
    })
    try {
      this.child.stdin.write(encodeCommand({ op: 'ping', id: 0 }))
    } catch (error) {
      settle(error)
    }
    return promise
  }

  spawn(file: string, args: string[], options: SpawnOptions): Promise<RustPtyHandle> {
    const { cwd, name, signal } = options
    const cols = rustPtyDimension(options.cols)
    const rows = rustPtyDimension(options.rows)
    const id = this.nextRequestId++
    const { promise, resolve, reject } = Promise.withResolvers<RustPtyHandle>()
    const forget = (): void => {
      this.pending.delete(id)
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const fail = (error: unknown): void => {
      forget()
      this.retireIfIdle()
      reject(error)
    }
    const cancel = (error: unknown): void => {
      this.command('dispose', id)
      fail(error)
    }
    const abort = (): void => cancel(signal?.reason)
    const timer = setTimeout(() => {
      cancel(new Error(`quirky-terminal-host timed out spawning ${file}`))
    }, SPAWN_TIMEOUT_MS)
    signal?.addEventListener('abort', abort, { once: true })
    this.pending.set(id, {
      fail,
      reply: (message) => {
        if (message.ok !== true) {
          fail(
            new Error(typeof message.error === 'string' ? message.error : 'Native PTY spawn failed')
          )
          return
        }
        const payload = message.payload
        if (
          typeof payload !== 'object' ||
          payload === null ||
          !('pid' in payload) ||
          typeof payload.pid !== 'number' ||
          !Number.isInteger(payload.pid) ||
          payload.pid <= 0
        ) {
          cancel(new Error('Invalid quirky-terminal-host spawn reply'))
          return
        }
        forget()
        const ptsName =
          'ptsName' in payload && typeof payload.ptsName === 'string' ? payload.ptsName : undefined
        const handle = new RustPtyHandle(this, id, payload.pid, file, ptsName, cols, rows)
        // The host starts reading after the spawn reply; register before consuming the next frame.
        this.handles.set(id, handle)
        resolve(handle)
      }
    })
    try {
      // These select the daemon child executable, not the user's shell runtime.
      const env: [string, string][] = []
      for (const key in options.env) {
        if (
          key !== BUN_INTERPRETER_ENV &&
          key !== TERMINAL_HOST_BIN_ENV &&
          Object.hasOwn(options.env, key)
        ) {
          env.push([key, options.env[key]])
        }
      }
      this.child.stdin.write(
        encodeCommand({ op: 'spawn', id, ptyId: id, file, args, cwd, env, name, cols, rows })
      )
    } catch (error) {
      fail(error)
    }
    return promise
  }

  async watchForegroundExit(
    ptyId: number,
    pid: number,
    agent: RecognizedAgentProcess['agent'],
    signal: AbortSignal,
    onGroup: (pgid: number) => void
  ): Promise<{ result: Promise<boolean> } | null> {
    if (!this.foregroundExitWatchRegistration || this.state !== 'open' || signal.aborted) {
      return null
    }
    const inspectId = this.nextRequestId++
    const { promise, resolve } = Promise.withResolvers<unknown>()
    const finishInspect = (payload?: unknown): void => {
      this.pending.delete(inspectId)
      clearTimeout(inspectTimer)
      signal.removeEventListener('abort', abortInspect)
      resolve(payload)
    }
    const abortInspect = (): void => finishInspect()
    const inspectTimer = setTimeout(abortInspect, HOST_START_TIMEOUT_MS)
    signal.addEventListener('abort', abortInspect, { once: true })
    this.pending.set(inspectId, {
      reply: ({ ok, payload }) => finishInspect(ok === true ? payload : undefined),
      fail: abortInspect
    })
    try {
      this.command('inspect', ptyId, { id: inspectId })
    } catch {
      abortInspect()
    }
    const inspected = await promise
    if (
      signal.aborted ||
      this.state !== 'open' ||
      typeof inspected !== 'object' ||
      inspected === null ||
      !('ptyId' in inspected) ||
      inspected.ptyId !== ptyId ||
      !('alive' in inspected) ||
      inspected.alive !== true ||
      !('observation' in inspected) ||
      !('foregroundProcess' in inspected) ||
      typeof inspected.foregroundProcess !== 'string' ||
      recognizeAgentProcess(inspected.foregroundProcess)?.agent !== agent
    ) {
      return null
    }
    const expected = readNativeForegroundIdentity(inspected.observation)
    if (
      !expected ||
      expected.root.pid !== pid ||
      expected.process.pid === pid ||
      !('fgPgid' in inspected) ||
      inspected.fgPgid !== expected.process.pid
    ) {
      return null
    }
    onGroup(expected.process.pid)
    const id = this.nextRequestId++
    const armed = Promise.withResolvers<{ result: Promise<boolean> } | null>()
    const exit = Promise.withResolvers<boolean>()
    const finish = (observed: boolean): void => {
      this.pending.delete(id)
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      // A positive exit can precede its registration ack on the native output queue.
      armed.resolve(observed ? { result: exit.promise } : null)
      exit.resolve(observed)
    }
    const cancel = (): void => {
      finish(false)
      try {
        this.command('cancelForegroundExit', ptyId, { watchId: id })
      } catch (error) {
        this.drain(error instanceof Error ? error : new Error(String(error)))
      }
    }
    const timer = setTimeout(cancel, HOST_START_TIMEOUT_MS)
    signal.addEventListener('abort', cancel, { once: true })
    this.pending.set(id, {
      reply: ({ ok, payload }) => {
        if (
          ok !== true ||
          typeof payload !== 'object' ||
          payload === null ||
          !('identity' in payload) ||
          !sameNativeForegroundIdentity(expected, readNativeForegroundIdentity(payload.identity))
        ) {
          cancel()
        } else if ('armed' in payload && payload.armed === true) {
          clearTimeout(timer)
          armed.resolve({ result: exit.promise })
        } else {
          finish('observed' in payload && payload.observed === true)
        }
      },
      fail: () => finish(false)
    })
    try {
      this.command('watchForegroundExit', ptyId, {
        id,
        expected,
        acknowledgeRegistration: true
      })
    } catch {
      cancel()
    }
    return armed.promise
  }

  command(op: string, ptyId: number, fields?: object): void {
    if (this.state === 'open') {
      this.child.stdin.write(encodeCommand({ op, ptyId, ...fields }))
    }
  }

  write(ptyId: number, data: string | Buffer): void {
    const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length
    if (this.state !== 'open' || size === 0) {
      return
    }
    const stdin = this.child.stdin
    const frameBytes = size + Math.ceil(size / WRITE_CHUNK_BYTES) * WRITE_PREFIX_BYTES
    if (stdin.writableLength + frameBytes > MAX_QUEUED_INPUT_BYTES) {
      throw new PtyInputQueueFullError()
    }
    const bytes = typeof data === 'string' ? Buffer.from(data) : data
    for (let start = 0; start < size; start += WRITE_CHUNK_BYTES) {
      stdin.write(encodeWrite(ptyId, bytes, start, Math.min(start + WRITE_CHUNK_BYTES, size)))
    }
  }

  writeWithSettlement(ptyId: number, data: string): WriteSettlement | Promise<WriteSettlement> {
    if (this.state !== 'open') {
      return writeRefused('transport_disposed')
    }
    if (data.length === 0) {
      return WRITE_ACCEPTED
    }
    if (!this.stdioWriteReceipt) {
      try {
        this.write(ptyId, data)
        return writeUnverifiable('native_admission_unavailable', true)
      } catch (error) {
        return error instanceof PtyInputQueueFullError
          ? writeRefused('transport_queue_full')
          : writeUnverifiable('transport_settlement_lost', true)
      }
    }

    const size = Buffer.byteLength(data)
    const stdin = this.child.stdin
    const frameBytes =
      size +
      Math.max(SETTLED_WRITE_PREFIX_BYTES, Math.ceil(size / WRITE_CHUNK_BYTES) * WRITE_PREFIX_BYTES)
    if (
      stdin.writableLength + frameBytes > MAX_QUEUED_INPUT_BYTES ||
      this.pendingWriteReceipts >= MAX_PENDING_WRITE_RECEIPTS
    ) {
      return writeRefused('transport_queue_full')
    }
    const id = this.nextRequestId++
    const frame = encodeSettledWrite(id, ptyId, data, size)
    const { promise, resolve } = Promise.withResolvers<WriteSettlement>()
    const finish = (settlement: WriteSettlement): void => {
      this.pending.delete(id)
      this.pendingWriteReceipts--
      clearTimeout(timer)
      resolve(settlement)
      this.retireIfIdle()
    }
    const lost = (): void => finish(writeUnverifiable('transport_settlement_lost', true))
    const timer = setTimeout(
      () => finish(writeUnverifiable('settlement_timeout', true)),
      WRITE_RECEIPT_TIMEOUT_MS
    )
    this.pendingWriteReceipts++
    this.pending.set(id, {
      fail: lost,
      reply: ({ ok, payload }) => {
        if (
          ok !== true ||
          !payload ||
          typeof payload !== 'object' ||
          !('writeAdmission' in payload)
        ) {
          lost()
          return
        }
        switch (payload.writeAdmission) {
          case 'accepted':
            finish(WRITE_ACCEPTED)
            break
          case 'queueFull':
            finish(writeRefused('transport_queue_full'))
            break
          case 'closed':
            finish(writeRefused('provider_refused_write'))
            break
          case 'unverifiable':
            finish(writeUnverifiable('provider_threw_after_handoff', true))
            break
          default:
            lost()
        }
      }
    })
    try {
      stdin.write(frame)
    } catch {
      // Even a synchronous stream error cannot prove the frame missed the native reader.
      if (this.pending.has(id)) {
        lost()
      }
    }
    return promise
  }

  release(ptyId: number): void {
    this.handles.delete(ptyId)
    this.retireIfIdle()
  }

  private acceptJson(message: unknown): void {
    if (typeof message !== 'object' || message === null) {
      throw new Error('Invalid quirky-terminal-host JSON envelope')
    }
    if ('id' in message && typeof message.id === 'number') {
      this.pending.get(message.id)?.reply({
        ok: 'ok' in message ? message.ok : undefined,
        error: 'error' in message ? message.error : undefined,
        payload: 'payload' in message ? message.payload : undefined
      })
    } else if ('ptyId' in message && typeof message.ptyId === 'number' && 'event' in message) {
      const handle = this.handles.get(message.ptyId)
      if (
        message.event === 'exit' &&
        'exitCode' in message &&
        typeof message.exitCode === 'number'
      ) {
        const signal =
          'signal' in message && typeof message.signal === 'number' ? message.signal : undefined
        handle?.acceptExit({
          exitCode: message.exitCode,
          ...(signal === undefined ? {} : { signal })
        })
      } else if (message.event === 'inputClosed') {
        handle?.acceptInputClosed('reason' in message ? message.reason : undefined)
      }
    }
  }

  retireIfIdle(): void {
    if (this.state === 'open' && this.pending.size === 0 && this.handles.size === 0) {
      this.close(false)
    }
  }

  private drain(error: Error): void {
    if (this.state !== 'open') {
      return
    }
    // Input can disappear before stdout delivers the last verified exits.
    this.state = 'draining'
    this.releaseSharedHost()
    this.child.stdin.destroy()
    for (const spawn of this.pending.values()) {
      spawn.fail(error)
    }
  }

  private fail(error: Error): void {
    if (this.state === 'closed') {
      return
    }
    this.close(true)
    for (const spawn of this.pending.values()) {
      spawn.fail(error)
    }
    if (this.handles.size > 0) {
      console.warn(`[quirky-terminal-host] bridge lost: ${error.message}`)
      for (const handle of this.handles.values()) {
        handle.acceptExit({ exitCode: UNVERIFIED_PROCESS_EXIT_CODE })
      }
    }
  }

  private close(failed: boolean): void {
    this.state = 'closed'
    this.releaseSharedHost()
    this.reader.clear()
    const child = this.child
    if (failed) {
      child.stdin.destroy()
    } else {
      // Finish queued dispose commands and let the Rust host reap children on EOF.
      child.stdin.end()
    }
  }

  private releaseSharedHost(): void {
    if (sharedHost !== this) {
      return
    }
    sharedHost = undefined
    const child = this.child
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => child.kill('SIGKILL'), HOST_EXIT_GRACE_MS)
      timer.unref()
      child.once('exit', () => clearTimeout(timer))
    }
  }
}
