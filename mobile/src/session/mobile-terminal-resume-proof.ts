import { TerminalOutputResumeCursor } from '../../../src/shared/rpc-contract/terminal-reconnect-params'
import type { TerminalWebViewHandle } from '../terminal/terminal-webview-contract'

export type MobileTerminalResumeOffer = { readonly token: string; readonly seq: number }
const MAX_PENDING_PARSES = 256

export function readMobileTerminalResumeOffer(
  event: Record<string, unknown>
): MobileTerminalResumeOffer | null {
  if (event.resumeToken === undefined) {
    return null
  }
  const parsed = TerminalOutputResumeCursor.safeParse({
    token: event.resumeToken,
    seq: event.outputSeq
  })
  return parsed.success ? parsed.data : null
}

export class MobileTerminalResumeProof {
  private ready = false
  private valid = true
  private receivedSeq: number
  private parsedSeq: number
  private readonly pending = new Map<number, boolean>()

  constructor(
    readonly terminal: TerminalWebViewHandle,
    private readonly offer: MobileTerminalResumeOffer
  ) {
    this.receivedSeq = this.parsedSeq = offer.seq
  }

  painted(): void {
    this.ready = true
  }

  request(terminal: TerminalWebViewHandle | undefined): MobileTerminalResumeOffer | undefined {
    return this.valid && this.ready && this.pending.size === 0 && terminal === this.terminal
      ? { token: this.offer.token, seq: this.parsedSeq }
      : undefined
  }

  receipt(sourceSeq: unknown, length: number): ((parsed: boolean) => void) | undefined {
    if (!this.valid) {
      return undefined
    }
    if (
      typeof sourceSeq !== 'number' ||
      !Number.isSafeInteger(sourceSeq) ||
      length <= 0 ||
      sourceSeq !== this.receivedSeq + length ||
      this.pending.size >= MAX_PENDING_PARSES
    ) {
      this.valid = false
      this.pending.clear()
      return undefined
    }
    this.receivedSeq = sourceSeq
    this.pending.set(sourceSeq, false)
    return (parsed) => {
      if (!this.valid || !this.pending.has(sourceSeq)) {
        return
      }
      if (!parsed) {
        this.valid = false
        this.pending.clear()
        return
      }
      this.pending.set(sourceSeq, true)
      for (const [seq, parsed] of this.pending) {
        if (!parsed) {
          break
        }
        this.parsedSeq = seq
        this.pending.delete(seq)
      }
    }
  }
}
