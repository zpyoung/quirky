import type { TurnUndoPreview, TurnUndoResult } from './turn-undo'
import type { TurnUndoCaller, TurnUndoPress, UnansweredTurnReply } from './turn-undo-caller'

export type TurnUndoStop = Extract<TurnUndoResult | UnansweredTurnReply, { ok: false }>
export type ShownTurnUndo = Extract<TurnUndoPreview, { ok: true }>

export type TurnUndoStep =
  | { at: 'idle' }
  | { at: 'checking' }
  | { at: 'confirming' | 'undoing'; preview: ShownTurnUndo }
  | { at: 'stopped'; stop: TurnUndoStop; unanswered?: TurnUndoPress }

/** One card's undo, from the preview to the answer. An undo whose answer was lost is asked about
 *  again under its own operation id, so it can't run a second time. */
export class TurnUndoFlow {
  private step: TurnUndoStep = { at: 'idle' }
  private asked: string[] | undefined
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly turnId: string,
    /** Null while the host is away. */
    private readonly caller: () => TurnUndoCaller | null
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly getStep = (): TurnUndoStep => this.step

  /** Asks the host what undoing the turn, or only `paths`, would do. */
  readonly start = (paths?: string[]): void => {
    if (this.step.at === 'checking' || this.step.at === 'undoing') {
      return
    }
    this.asked = paths
    this.move({ at: 'checking' })
    void this.preview(paths).then((preview) =>
      this.move(preview.ok ? { at: 'confirming', preview } : { at: 'stopped', stop: preview })
    )
  }

  readonly confirm = (): void => {
    const caller = this.caller()
    if (this.step.at !== 'confirming' || this.step.preview.previewId === null) {
      return
    }
    const { preview } = this.step
    if (!caller) {
      this.move({ at: 'stopped', stop: { ok: false, reason: 'failed' } })
      return
    }
    this.move({ at: 'undoing', preview })
    this.press({ previewId: this.step.preview.previewId, operationId: caller.newOperationId() })
  }

  readonly again = (): void => {
    if (this.step.at === 'stopped' && this.step.unanswered) {
      const { unanswered } = this.step
      this.move({ at: 'checking' })
      this.press(unanswered, true)
    } else {
      this.start(this.asked)
    }
  }

  /** Does nothing while files are written: that can't be called off. */
  readonly close = (): void => {
    if (this.step.at === 'confirming' || this.step.at === 'stopped') {
      this.move({ at: 'idle' })
    }
  }

  private async preview(paths?: string[]): ReturnType<TurnUndoCaller['preview']> {
    return this.caller()?.preview(this.turnId, paths) ?? { ok: false, reason: 'failed' }
  }

  private press(press: TurnUndoPress, isRepeat = false): void {
    const asked: ReturnType<TurnUndoCaller['undo']> =
      this.caller()?.undo(this.turnId, press) ??
      Promise.resolve({ ok: false, reason: 'unconfirmed' })
    void asked.then((reply) => {
      if (reply.ok) {
        this.move({ at: 'idle' })
        return
      }
      // a repeat the host didn't take says nothing about the first press
      const isUnanswered = reply.reason === 'unconfirmed' || (isRepeat && reply.reason === 'failed')
      this.move(
        isUnanswered
          ? { at: 'stopped', stop: { ok: false, reason: 'unconfirmed' }, unanswered: press }
          : { at: 'stopped', stop: reply }
      )
    })
  }

  private move(step: TurnUndoStep): void {
    this.step = step
    for (const listener of this.listeners) {
      listener()
    }
  }
}
