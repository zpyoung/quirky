import { basename } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { IEvent, IPty } from 'node-pty'

const EARLY_OUTPUT_LIMIT = 512 * 1024

type PtyExit = { exitCode: number; signal?: number }
type PtyControl = 'resize' | 'pause' | 'resume' | 'kill' | 'signal' | 'dispose'

type RustPtyTransport = {
  command(op: PtyControl, ptyId: number, fields?: object): void
  write(ptyId: number, data: string | Buffer): void
  release(ptyId: number): void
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
    if (!this.inputClosed && !this.exitEvent && !this.disposed) {
      if (this.handleFlowControl && data === '\x13') {
        this.pause()
      } else if (this.handleFlowControl && data === '\x11') {
        this.resume()
      } else {
        this.transport.write(this.ptyId, data)
      }
    }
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
    this.disposed = true
    this.earlyData = ''
    this.dataListeners.clear()
    this.exitListeners.clear()
    this.transport.release(this.ptyId)
  }

  acceptData(bytes: Buffer): void {
    this.publishData(this.decoder.write(bytes))
  }

  acceptInputClosed(reason: unknown): void {
    if (reason !== 'write_queue_overflow') {
      this.inputClosed = true
    }
  }

  acceptExit(event: PtyExit): void {
    this.exitEvent = event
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
