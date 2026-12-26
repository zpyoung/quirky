import type { FreshStartPreview, FreshStartRefusal, FreshStartResult } from './fresh-start'
import type { FreshStartCaller, FreshStartPress } from './fresh-start-caller'

export type ShownFreshStart = Extract<FreshStartPreview, { ok: true }>
export type FreshStartStop = FreshStartRefusal | 'failed' | 'unconfirmed'

export type FreshStartStep =
  | { at: 'idle' }
  | { at: 'checking' }
  | { at: 'confirming' | 'starting'; preview: ShownFreshStart }
  | { at: 'stopped'; reason: FreshStartStop; unanswered?: FreshStartPress }

/** One chat's fresh start, from the preview to the new chat. A start whose answer was lost is asked
 *  about again under its own operation id, so it can't make a second chat. */
export class FreshStartFlow {
  private step: FreshStartStep = { at: 'idle' }
  private readonly listeners = new Set<() => void>()

  constructor(
    /** Null while the host is away. */
    private readonly caller: () => FreshStartCaller | null,
    private readonly onStarted: (chat: Extract<FreshStartResult, { ok: true }>) => void
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly getStep = (): FreshStartStep => this.step

  readonly open = (): void => {
    if (this.step.at === 'checking' || this.step.at === 'starting') {
      return
    }
    this.move({ at: 'checking' })
    const asked =
      this.caller()?.preview() ?? Promise.resolve({ ok: false, reason: 'failed' } as const)
    void asked.then((preview) =>
      this.move(
        preview.ok ? { at: 'confirming', preview } : { at: 'stopped', reason: preview.reason }
      )
    )
  }

  readonly confirm = (note = ''): void => {
    if (this.step.at !== 'confirming') {
      return
    }
    const { preview } = this.step
    const caller = this.caller()
    if (!caller) {
      this.move({ at: 'stopped', reason: 'failed' })
      return
    }
    this.move({ at: 'starting', preview })
    const said = note.trim()
    this.press({
      previewId: preview.previewId,
      operationId: caller.newOperationId(),
      ...(said === '' ? {} : { note: said })
    })
  }

  readonly again = (): void => {
    if (this.step.at === 'stopped' && this.step.unanswered) {
      const { unanswered } = this.step
      this.move({ at: 'checking' })
      this.press(unanswered)
    } else {
      this.open()
    }
  }

  /** Does nothing while the host makes the new chat: that can't be called off. */
  readonly close = (): void => {
    if (this.step.at === 'confirming' || this.step.at === 'stopped') {
      this.move({ at: 'idle' })
    }
  }

  private press(press: FreshStartPress): void {
    const asked: ReturnType<FreshStartCaller['start']> =
      this.caller()?.start(press) ?? Promise.resolve({ ok: false, reason: 'unconfirmed' })
    void asked.then((reply) => {
      if (reply.ok) {
        this.move({ at: 'idle' })
        this.onStarted(reply)
      } else {
        const { reason } = reply
        this.move({
          at: 'stopped',
          reason,
          ...(reason === 'unconfirmed' ? { unanswered: press } : {})
        })
      }
    })
  }

  private move(step: FreshStartStep): void {
    this.step = step
    for (const listener of this.listeners) {
      listener()
    }
  }
}
