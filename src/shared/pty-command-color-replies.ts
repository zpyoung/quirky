import { createOsc133CommandFinishedScanner } from './terminal-osc133-command-finished'
import {
  slicePtyIngressSourceSpan,
  type PtyIngressSourceSpan
} from './pty-startup-ingress-contract'

const QUERY_SETTLE_MS = 20
const MAX_HELD_CHARS = 64 * 1024
const MAX_HELD_READS = 128

export type DeferredColorRead =
  | { kind: 'data'; chunk: PtyIngressSourceSpan; charged?: boolean }
  | { kind: 'echo'; chunk: PtyIngressSourceSpan }

type HeldColor = {
  first: PtyIngressSourceSpan
  later: DeferredColorRead[]
  lookahead: ReturnType<typeof createOsc133CommandFinishedScanner>
  finishSeq: number | null
  scannedFrom: number
  end: number
  timer: ReturnType<typeof setTimeout>
}

/** The bytes behind a color query cannot reach subscribers before its reply is decided. */
export class PtyCommandColorReplies {
  private command: number | null = null
  private nextCommand = 0
  private held: HeldColor | undefined
  private verdict: { command: number | null; end: number; drop: boolean } | undefined
  private closing = false
  private readonly commandMarkers = createOsc133CommandFinishedScanner(
    () => {
      this.command = null
    },
    () => {
      this.command = ++this.nextCommand
    }
  )

  constructor(private readonly wake: () => void) {}

  get waiting(): boolean {
    return this.held !== undefined
  }

  observe(data: string): void {
    this.commandMarkers.scan(data)
  }

  consider(input: PtyIngressSourceSpan, start: number, end: number): 'answer' | 'drop' | 'wait' {
    if (this.closing) {
      return 'drop'
    }
    if (this.command === null) {
      return 'answer'
    }
    const rawEnd = input.rawStartSeq + end
    if (this.verdict?.command === this.command && rawEnd <= this.verdict.end) {
      return this.verdict.drop ? 'drop' : 'answer'
    }
    if (input.data.length - start > MAX_HELD_CHARS) {
      this.verdict = { command: this.command, end: input.rawEndSeq, drop: true }
      return 'drop'
    }
    const held: HeldColor = {
      first: slicePtyIngressSourceSpan(input, start),
      later: [],
      finishSeq: null,
      scannedFrom: rawEnd,
      end: input.rawEndSeq,
      lookahead: createOsc133CommandFinishedScanner(
        () => {},
        undefined,
        (finishEnd) => {
          held.finishSeq ??= held.scannedFrom + finishEnd
        }
      ),
      timer: setTimeout(this.wake, QUERY_SETTLE_MS)
    }
    held.timer.unref?.()
    held.lookahead.scan(input.data.slice(end))
    if (held.finishSeq !== null) {
      clearTimeout(held.timer)
      this.verdict = { command: this.command, end: held.finishSeq, drop: true }
      return 'drop'
    }
    this.held = held
    return 'wait'
  }

  /** queue: accounted here; settle-first: caller must settle and then handle this span afresh. */
  defer(read: DeferredColorRead): 'wait' | 'finished' | 'settle-first' {
    const held = this.held
    if (
      !held ||
      held.later.length >= MAX_HELD_READS ||
      read.chunk.rawEndSeq - held.first.rawStartSeq > MAX_HELD_CHARS
    ) {
      return 'settle-first'
    }
    held.later.push(read)
    held.end = read.chunk.rawEndSeq
    if (read.kind === 'data') {
      held.scannedFrom = read.chunk.rawStartSeq
      held.lookahead.scan(read.chunk.data)
    } else {
      held.lookahead.reset()
    }
    return held.finishSeq === null ? 'wait' : 'finished'
  }

  take(drop: boolean, closing = false): Pick<HeldColor, 'first' | 'later'> | undefined {
    this.closing ||= closing
    const held = this.held
    if (!held) {
      return undefined
    }
    this.held = undefined
    clearTimeout(held.timer)
    this.verdict = {
      command: this.command,
      end: held.finishSeq ?? held.end,
      drop: drop || held.finishSeq !== null
    }
    return held
  }

  endFinalFlush(): void {
    this.closing = false
  }
}
