import { createHash } from 'node:crypto'
import {
  HARNESS_BRIDGE_LIMITS,
  type HarnessCall
} from '../../../shared/harness-bridge/harness-bridge-frames'
import { HarnessBridgeError } from './host-module'

const REMEMBERED_ANSWERS = 256

type Work = { digest: string; answer: Promise<unknown>; abort: AbortController }

/** What a call asks for, to tell a repeat of it from another call under its id. */
export function callDigest(frame: HarnessCall): string {
  const { type, run, module, name } = frame
  const body = frame.type === 'request' ? frame.params : frame.payload
  return createHash('sha256')
    .update(JSON.stringify([type, run, module, name, body]))
    .digest('hex')
}

/** Works on each call id once. A repeat of the same call shares its answer; an id used for
 *  something else is refused. A call that failed, or whose answer isn't kept, may be tried again. */
export class HarnessCallReceipts {
  private readonly working = new Map<string, Work>()
  private readonly answered = new Map<string, { digest: string; answer: unknown }>()

  async answer(
    id: string,
    digest: string,
    deadlineMs: number,
    work: (signal: AbortSignal) => Promise<unknown>,
    keepAnswer: boolean
  ): Promise<unknown> {
    const known = this.answered.get(id) ?? this.working.get(id)
    if (known) {
      if (known.digest !== digest) {
        throw new HarnessBridgeError('id-reused')
      }
      return known.answer
    }
    if (this.working.size >= HARNESS_BRIDGE_LIMITS.waiting) {
      throw new HarnessBridgeError('busy')
    }
    const abort = new AbortController()
    const answer = this.untilStopped(abort, deadlineMs, work)
    this.working.set(id, { digest, answer, abort })
    try {
      const settled = await answer
      if (!keepAnswer) {
        return settled
      }
      this.answered.set(id, { digest, answer: settled })
      for (const oldest of this.answered.keys()) {
        if (this.answered.size <= REMEMBERED_ANSWERS) {
          break
        }
        this.answered.delete(oldest)
      }
      return settled
    } finally {
      this.working.delete(id)
    }
  }

  cancel(id: string): void {
    this.working.get(id)?.abort.abort(new HarnessBridgeError('cancelled'))
  }

  cancelAll(): void {
    for (const id of this.working.keys()) {
      this.cancel(id)
    }
  }

  /** Settles when told to stop even if `work` ignores its signal. */
  private async untilStopped(
    abort: AbortController,
    deadlineMs: number,
    work: (signal: AbortSignal) => Promise<unknown>
  ): Promise<unknown> {
    const { signal } = abort
    const timer = setTimeout(() => abort.abort(new HarnessBridgeError('expired')), deadlineMs)
    timer.unref()
    try {
      return await Promise.race([
        work(signal),
        new Promise<never>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        )
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}
