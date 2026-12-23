import type { TurnChangesWriter } from '../../../../shared/turn-changes-review'

/** How often a running turn looks for others. Not on each journal commit: a streaming reply commits
 *  many times a second, and a look lists the workspace's terminals. */
export const TURN_WRITER_SAMPLE_MS = 2_000

/** Each writer once, in the order first given. */
export function distinctTurnWriters(writers: readonly TurnChangesWriter[]): TurnChangesWriter[] {
  return [...new Map(writers.map((writer) => [`${writer.kind}\0${writer.name}`, writer])).values()]
}

/** Collects everyone seen working while a turn runs, not only those still there when it ends. */
export class TurnWriterWatch {
  private seen: TurnChangesWriter[] = []
  private looking: Promise<void> | null = null
  private readonly timer: ReturnType<typeof setInterval>

  constructor(private readonly list: () => Promise<TurnChangesWriter[]>) {
    this.timer = setInterval(() => void this.look(), TURN_WRITER_SAMPLE_MS)
    this.timer.unref?.()
    void this.look()
  }

  /** One last look, then everyone seen. */
  async stop(): Promise<TurnChangesWriter[]> {
    this.abandon()
    await this.looking
    await this.look()
    return this.seen
  }

  abandon(): void {
    clearInterval(this.timer)
  }

  private look(): Promise<void> {
    this.looking ??= this.list()
      .then((found) => {
        this.seen = distinctTurnWriters([...this.seen, ...found])
      })
      // a failed look only costs a name
      .catch(() => undefined)
      .finally(() => {
        this.looking = null
      })
    return this.looking
  }
}
