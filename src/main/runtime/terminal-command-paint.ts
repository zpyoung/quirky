import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'
import { createOsc133CommandFinishedScanner } from '../../shared/terminal-osc133-command-finished'
import { normalizeTerminalChunk } from './terminal-ansi-normalization'

// eslint-disable-next-line no-control-regex -- control bytes are exactly what is not visible.
const VISIBLE_CHARACTER_RE = /[^\s\u0000-\u001f\u007f-\u009f]/

function hasVisibleText(normalizedText: string): boolean {
  return (
    normalizedText.length > 0 && VISIBLE_CHARACTER_RE.test(stripAnsiEscapeSequences(normalizedText))
  )
}

/**
 * Where the running command's own output begins. Quirky's shell integration prints OSC 133;C
 * after the prompt and the echoed command line, right before the command runs, so only
 * visible output after it can be the command's.
 */
export class TerminalCommandPaint {
  private awaitingPaint = false
  private commandFinished = false
  private sawLivePaint = false
  private waitingForReattachPaint = false
  private markerEndInChunk = -1
  private commandBoundaryAt: number | null = null
  private readonly scanner = createOsc133CommandFinishedScanner(
    () => {},
    (endInChunk) => {
      this.commandFinished = false
      this.markerEndInChunk = endInChunk
    },
    (endInChunk) => {
      this.commandFinished = true
      this.markerEndInChunk = endInChunk
    }
  )

  observe(data: string, normalizedText: string, at: number): void {
    this.markerEndInChunk = -1
    this.scanner.scan(data)
    if (this.markerEndInChunk !== -1) {
      this.commandBoundaryAt = Math.max(this.commandBoundaryAt ?? at, at)
    }
    if (this.commandFinished) {
      return
    }
    if (this.markerEndInChunk !== -1) {
      // Why the rest of this chunk counts: a fast binary can paint in the same read as the marker.
      const painted = hasVisibleText(normalizeTerminalChunk(data.slice(this.markerEndInChunk)).text)
      this.awaitingPaint = !painted
      if (painted) {
        this.noteLivePaint()
      }
      return
    }
    if ((this.awaitingPaint || !this.sawLivePaint) && hasVisibleText(normalizedText)) {
      this.noteLivePaint()
    }
  }

  fenceReattach(): void {
    if (!this.sawLivePaint) {
      this.waitingForReattachPaint = true
    }
  }

  get latestBoundaryAt(): number | null {
    return this.commandBoundaryAt
  }

  get commandEnded(): boolean {
    return this.commandFinished
  }

  private noteLivePaint(): void {
    this.awaitingPaint = false
    this.sawLivePaint = true
    this.waitingForReattachPaint = false
  }

  hasPainted(): boolean {
    return !this.commandFinished && !this.awaitingPaint && !this.waitingForReattachPaint
  }
}

export type TerminalCommandPaintRecord = { commandPaint?: TerminalCommandPaint }

export function fenceTerminalReattachPaint(record: TerminalCommandPaintRecord): void {
  record.commandPaint ??= new TerminalCommandPaint()
  record.commandPaint.fenceReattach()
}

/** `normalizedText` is the chunk as the tail buffer received it (pending escapes resolved). */
export function observeTerminalCommandPaint(
  record: TerminalCommandPaintRecord,
  data: string,
  normalizedText: string,
  at: number
): void {
  record.commandPaint ??= new TerminalCommandPaint()
  record.commandPaint.observe(data, normalizedText, at)
}

/**
 * Why no marker reads as painted: some launches get no command boundary (older fish, SSH relay
 * zsh, shells Quirky could not wrap, and Windows launches that pass the command in shell args), so
 * any output is all the evidence there is.
 */
export function hasTerminalCommandPainted(record: TerminalCommandPaintRecord): boolean {
  return record.commandPaint?.hasPainted() ?? true
}
