/** Which process ends when a boundary is reached. `reply` loses only the answer; nobody exits. */
export type Loss = 'worker' | 'host' | 'reply'

type Armed = { boundary: string; loss: Loss; reached: () => void }

/** Never settles, so no catch or finally block runs: a killed process gets no chance to clean up. */
export const EXITED = new Promise<never>(() => {})

/**
 * Names every point where a host call or an external effect starts and ends, and ends a process at
 * one of them. The trace shows which boundaries a run really crossed.
 */
export class ExitBoundaries {
  readonly trace: string[] = []
  private armed: Armed | null = null
  private readonly holds: { boundary: string; reached: () => void; released: Promise<void> }[] = []

  constructor(private readonly exit: (loss: Exclude<Loss, 'reply'>, worker?: string) => void) {}

  /** Resolves once the next crossing of `boundary` has ended the process. */
  arm(boundary: string, loss: Loss): Promise<void> {
    if (this.armed) {
      throw new Error(`Already waiting for ${this.armed.boundary}`)
    }
    if (loss === 'worker' && boundary.startsWith('agent.')) {
      throw new Error('Only the host is at the agent boundary, so no worker can exit there')
    }
    return new Promise((resolve) => {
      this.armed = { boundary, loss, reached: resolve }
    })
  }

  /** Keeps the next crossing of `boundary` waiting, so other work can overtake it. */
  hold(boundary: string): { reached: Promise<void>; release: () => void } {
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const reached = new Promise<void>((resolve) => {
      this.holds.push({ boundary, reached: resolve, released })
    })
    return { reached, release }
  }

  async cross(boundary: string, worker?: string): Promise<void> {
    this.trace.push(boundary)
    const index = this.holds.findIndex((held) => held.boundary === boundary)
    const [held] = index === -1 ? [] : this.holds.splice(index, 1)
    if (held) {
      held.reached()
      await held.released
    }
    if (this.armed?.boundary !== boundary) {
      return
    }
    const { loss, reached } = this.armed
    this.armed = null
    if (loss === 'reply') {
      reached()
      throw new Error(`${boundary} timed out`)
    }
    this.exit(loss, worker)
    reached()
    await EXITED
  }

  assertDisarmed(): void {
    if (this.armed) {
      throw new Error(`The run never reached ${this.armed.boundary}`)
    }
    const [held] = this.holds
    if (held) {
      throw new Error(`The run never reached ${held.boundary}`)
    }
  }
}

/** The four exit points around one session launch made by a Workstreams worker. */
export const LAUNCH_EXITS = [
  { point: 'before intent', boundary: 'quirky.workstreams sessions.launch requested' },
  { point: 'after intent', boundary: 'agent.launchReplay requested' },
  { point: 'after the side effect', boundary: 'agent.launchReplay performed' },
  { point: 'before acknowledgement', boundary: 'quirky.workstreams sessions.launch answered' }
] as const
