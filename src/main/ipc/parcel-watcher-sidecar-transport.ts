import type { ChildProcessHandle } from '@quirky/process-host/process-spec'
import { registerRustWatcherSend } from './parcel-watcher-child-messaging'
import { wasWatcherChildSignalled } from './parcel-watcher-child-termination'
import type { HostToWatcherMessage, WatcherToHostMessage } from './parcel-watcher-process-protocol'
import { recordRustSidecarFailure, recordRustSidecarSpawnFailure } from './rust-sidecar-discovery'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import {
  parseRustWatcherFrame,
  RUST_WATCHER_PROTOCOL_VERSION,
  type RustWatcherPing
} from './rust-watcher-protocol'

// Matches native/quirky-sidecar/src/canary.rs; the crash fuse still counts these restarts.
const CANARY_STALL_RESTART_EXIT_CODE = 2
const PIPE_DRAIN_TIMEOUT_MS = 2_000
const HELLO_TIMEOUT_MS = 3_000
const HEARTBEAT_INTERVAL_MS = 15_000
const HEARTBEAT_TIMEOUT_MS = 10_000
const MAX_STDIN_BYTES = 256 * 1024
// Allow a full 5,000-event batch with escaped macOS paths, but cap an unterminated frame.
const MAX_FRAME_CHARS = 32 * 1024 * 1024

export type WatcherChildMessage = (child: ChildProcessHandle, message: WatcherToHostMessage) => void
export type WatcherChildGone = (
  child: ChildProcessHandle,
  code?: number | null,
  signal?: NodeJS.Signals | null,
  useParcel?: boolean
) => void

export class WatcherSidecarTransport {
  private ready = false
  private stopped = false
  private finished = false
  private nextPing = 1
  private awaitingPong: number | null = null
  private fragment = ''
  private queuedFrames: string[] = []
  private queuedBytes = 0
  private watchdog: NodeJS.Timeout | undefined
  private drainTimer: NodeJS.Timeout | undefined

  constructor(
    private readonly child: ChildProcessHandle,
    private readonly onMessage: WatcherChildMessage,
    private readonly onGone: WatcherChildGone,
    private readonly finalizePhysicalExit: () => void
  ) {
    registerRustWatcherSend(child, (message) => this.write(message))
    // Let exit classify EPIPE races; if the process stays alive, the watchdog owns recovery.
    child.stdin?.on('error', () => undefined)
    child.stdout?.on('error', () => undefined)
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => this.receive(chunk))
    child.on('error', (error) => {
      if (!this.stopped && !wasWatcherChildSignalled(child)) {
        this.stopWriting()
        recordRustSidecarSpawnFailure(error)
        this.onGone(child)
      }
    })
    child.once('exit', (code, signal) => {
      if (
        !this.stopped &&
        !wasWatcherChildSignalled(child) &&
        (code !== CANARY_STALL_RESTART_EXIT_CODE || signal)
      ) {
        recordRustSidecarFailure(`quirky-sidecar exited (code=${code}, signal=${signal})`)
      }
      this.stopWriting()
      this.finalizePhysicalExit()
      // Drain terminal replies before replay, unless another process keeps a pipe open.
      this.drainTimer = setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        this.finish(code, signal)
      }, PIPE_DRAIN_TIMEOUT_MS)
      this.drainTimer.unref()
    })
    child.once('close', (code, signal) => this.finish(code, signal))
    this.armWatchdog(HELLO_TIMEOUT_MS, () => this.fail('quirky-sidecar hello timed out'))
  }

  private stopWriting(): void {
    this.stopped = true
    clearTimeout(this.watchdog)
    this.queuedFrames = []
    this.queuedBytes = 0
  }

  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.finished) {
      return
    }
    this.finished = true
    clearTimeout(this.drainTimer)
    this.stopWriting()
    this.finalizePhysicalExit()
    this.onGone(this.child, code, signal)
  }

  private fail(reason: string, permanent = false): void {
    if (this.stopped || wasWatcherChildSignalled(this.child)) {
      return
    }
    this.stopWriting()
    const useParcel = !isBunCompiledExecutable()
    if (!recordRustSidecarFailure(reason, permanent)) {
      const recovery = useParcel ? 'restarting with Parcel' : 'restarting the Rust watcher'
      console.warn(`[parcel-watcher-process] ${recovery}: ${reason}`)
    }
    // Termination must release native handles before replaying the roots.
    this.onGone(this.child, undefined, undefined, useParcel)
  }

  private armWatchdog(delay: number, next: () => void): void {
    clearTimeout(this.watchdog)
    this.watchdog = setTimeout(next, delay)
    this.watchdog.unref()
  }

  private scheduleHeartbeat(): void {
    this.armWatchdog(HEARTBEAT_INTERVAL_MS, () => {
      const id = this.nextPing++
      this.awaitingPong = id
      this.armWatchdog(HEARTBEAT_TIMEOUT_MS, () => this.fail('quirky-sidecar heartbeat timed out'))
      this.write({ op: 'ping', id })
    })
  }

  private write(message: HostToWatcherMessage | RustWatcherPing): void {
    const { stdin } = this.child
    if (this.stopped || !stdin) {
      return
    }
    const line = `${JSON.stringify(message)}\n`
    const bytes = Buffer.byteLength(line)
    if (this.queuedBytes + stdin.writableLength + bytes > MAX_STDIN_BYTES) {
      this.fail('quirky-sidecar command backlog exceeded its limit')
      return
    }
    if (this.ready) {
      stdin.write(line)
    } else {
      this.queuedFrames.push(line)
      this.queuedBytes += bytes
    }
  }

  private receive(chunk: string): void {
    let start = 0
    // Only LF is a separator; filenames can contain Unicode line separators.
    for (let lf = chunk.indexOf('\n'); lf !== -1; lf = chunk.indexOf('\n', start)) {
      if (this.fragment.length + lf - start > MAX_FRAME_CHARS) {
        this.fail('quirky-sidecar emitted an oversized frame')
        return
      }
      const frame = parseRustWatcherFrame(this.fragment + chunk.slice(start, lf))
      this.fragment = ''
      start = lf + 1
      if (frame?.op === 'hello' && !this.ready && !this.stopped) {
        if (frame.version !== RUST_WATCHER_PROTOCOL_VERSION) {
          this.fail(`quirky-sidecar protocol version ${frame.version} is incompatible`, true)
          return
        }
        this.ready = true
        for (const queued of this.queuedFrames) {
          this.child.stdin?.write(queued)
        }
        this.queuedFrames = []
        this.queuedBytes = 0
        this.scheduleHeartbeat()
      } else if (!this.ready || !frame || frame.op === 'hello') {
        continue
      } else if (frame.op === 'pong') {
        if (!this.stopped && frame.id === this.awaitingPong) {
          this.awaitingPong = null
          this.scheduleHeartbeat()
        }
      } else {
        this.onMessage(this.child, frame)
      }
    }
    if (this.fragment.length + chunk.length - start > MAX_FRAME_CHARS) {
      this.fragment = ''
      this.fail('quirky-sidecar emitted an oversized frame')
    } else {
      this.fragment += chunk.slice(start)
    }
  }
}
