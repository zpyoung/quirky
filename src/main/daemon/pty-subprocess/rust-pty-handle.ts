import { basename } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { IEvent, IPty } from 'node-pty'
import type { RecognizedAgentProcess } from '../../../shared/agent-process-recognition'
import {
  isSettledWrite,
  WRITE_ACCEPTED,
  writeRefused,
  type WriteSettlement
} from '../../../shared/pty-write-settlement'

const EARLY_OUTPUT_LIMIT = 512 * 1024

type PtyExit = { exitCode: number; signal?: number }
type PtyControl = 'resize' | 'pause' | 'resume' | 'kill' | 'signal' | 'dispose'
type ForegroundWatch = { controller: AbortController; pgid: number | null }

type RustPtyTransport = {
  command(op: PtyControl, ptyId: number, fields?: object): void
  write(ptyId: number, data: string | Buffer): void
  writeWithSettlement(ptyId: number, data: string): WriteSettlement | Promise<WriteSettlement>
  release(ptyId: number): void
  watchForegroundExit(
    ptyId: number,
    pid: number,
    agent: RecognizedAgentProcess['agent'],
    signal: AbortSignal,
    onGroup: (pgid: number) => void
  ): Promise<{ result: Promise<boolean> } | null>
}

export function rustPtyDimension(size: number): number {
  return Math.min(0xffff, Math.max(1, Math.trunc(size)))
}

function deliver<T>(listener: (event: T) => void, event: T): void {
  try {
    listener(event)
  } catch (error) {
    // A terminal listener cannot retire the bridge and unrelated sessions.
    console.error('[quirky-terminal-host] PTY listener failed:', error)
  }
}

export class RustPtyHandle implements IPty {
  readonly processNameIsSpawnFile = true
  handleFlowControl = false
  readonly process: string
  private readonly decoder = new StringDecoder('utf8')
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: PtyExit) => void>()
  private earlyData = ''
  private exitEvent: PtyExit | undefined
  private inputClosed = false
  private disposed = false
  private foregroundWatch: ForegroundWatch | null = null

  constructor(
    private readonly transport: RustPtyTransport,
    private readonly ptyId: number,
    readonly pid: number,
    file: string,
    readonly ptsName: string | undefined,
    public cols: number,
    public rows: number
  ) {
    this.process = basename(file)
  }

  readonly onData: IEvent<string> = (listener) => {
    if (!this.disposed) {
      this.dataListeners.add(listener)
      const early = this.earlyData
      this.earlyData = ''
      if (early) {
        listener(early)
      }
    }
    return { dispose: () => this.dataListeners.delete(listener) }
  }

  readonly onExit: IEvent<PtyExit> = (listener) => {
    const event = this.exitEvent
    if (event) {
      let subscribed = true
      queueMicrotask(() => {
        if (subscribed && !this.disposed) {
          listener(event)
        }
      })
      return {
        dispose: () => {
          subscribed = false
        }
      }
    }
    if (!this.disposed) {
      this.exitListeners.add(listener)
    }
    return { dispose: () => this.exitListeners.delete(listener) }
  }

  write(data: string | Buffer): void {
    if (!this.inputClosed && !this.exitEvent && !this.disposed && !this.applyFlowControl(data)) {
      this.transport.write(this.ptyId, data)
      this.foregroundWatch?.controller.abort()
    }
  }

  writeWithSettlement(data: string): WriteSettlement | Promise<WriteSettlement> {
    if (this.inputClosed || this.exitEvent || this.disposed) {
      return writeRefused('provider_refused_write')
    }
    if (this.applyFlowControl(data)) {
      return WRITE_ACCEPTED
    }
    const settlement = this.transport.writeWithSettlement(this.ptyId, data)
    if (!isSettledWrite(settlement) || settlement.outcome !== 'refused') {
      this.foregroundWatch?.controller.abort()
    }
    return settlement
  }

  private applyFlowControl(data: string | Buffer): boolean {
    if (this.handleFlowControl && data === '\x13') {
      this.pause()
      return true
    }
    if (this.handleFlowControl && data === '\x11') {
      this.resume()
      return true
    }
    return false
  }

  resize(cols: number, rows: number): void {
    this.cols = rustPtyDimension(cols)
    this.rows = rustPtyDimension(rows)
    this.command('resize', { cols: this.cols, rows: this.rows })
  }

  clear(): void {
    // macOS PTYs do not store a screen buffer.
  }

  pause(): void {
    this.command('pause')
  }

  resume(): void {
    this.command('resume')
  }

  kill(signal?: string): void {
    this.command('kill', { signal })
  }

  signalProcess(signal: string): void {
    this.command('signal', { signal })
  }

  destroy(): void {
    this.command('dispose')
    this.foregroundWatch?.controller.abort()
    this.disposed = true
    this.earlyData = ''
    this.dataListeners.clear()
    this.exitListeners.clear()
    this.transport.release(this.ptyId)
  }

  async watchForegroundExit(
    agent: RecognizedAgentProcess['agent'],
    signal: AbortSignal
  ): Promise<{ result: Promise<boolean> } | null> {
    if (this.exitEvent || this.disposed || this.inputClosed || signal.aborted) {
      return null
    }
    this.foregroundWatch?.controller.abort()
    const watch: ForegroundWatch = { controller: new AbortController(), pgid: null }
    this.foregroundWatch = watch
    const clear = (): void => {
      if (this.foregroundWatch === watch) {
        this.foregroundWatch = null
      }
    }
    const armed = await this.transport.watchForegroundExit(
      this.ptyId,
      this.pid,
      agent,
      AbortSignal.any([signal, watch.controller.signal]),
      (pgid) => {
        if (this.foregroundWatch === watch) {
          watch.pgid = pgid
        }
      }
    )
    if (!armed) {
      clear()
      return null
    }
    return { result: armed.result.finally(clear) }
  }

  acceptData(bytes: Buffer, pgid: number): void {
    const watch = this.foregroundWatch
    if (watch && watch.pgid !== null && watch.pgid !== pgid) {
      watch.controller.abort()
    }
    this.publishData(this.decoder.write(bytes))
  }

  acceptInputClosed(reason: unknown): void {
    if (reason !== 'write_queue_overflow') {
      this.inputClosed = true
      this.foregroundWatch?.controller.abort()
    }
  }

  acceptExit(event: PtyExit): void {
    this.exitEvent = event
    this.foregroundWatch?.controller.abort()
    this.transport.release(this.ptyId)
    this.publishData(this.decoder.end())
    for (const listener of this.exitListeners) {
      deliver(listener, event)
    }
    this.dataListeners.clear()
    this.exitListeners.clear()
  }

  private publishData(text: string): void {
    if (!text) {
      return
    }
    if (this.dataListeners.size === 0) {
      // Spawn reply, output and exit can be batched before the caller gets the handle.
      this.earlyData = (this.earlyData + text).slice(-EARLY_OUTPUT_LIMIT)
      return
    }
    for (const listener of this.dataListeners) {
      deliver(listener, text)
    }
  }

  private command(op: PtyControl, fields?: object): void {
    if (!this.exitEvent && !this.disposed) {
      this.transport.command(op, this.ptyId, fields)
    }
  }
}
