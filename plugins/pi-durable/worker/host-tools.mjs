import { randomUUID } from 'node:crypto'

/**
 * The worker's side of the host's scoped tools, shaped like the model relay: ask by one frame,
 * answered by a command with the same call id. The worker holds no workspace path and no grant;
 * the host resolves both again for every request it answers.
 *
 * Nothing is asked until the host declares itself ready with `tools-ready`. A practice or older
 * host that never declares it gets no tool requests and no verification pass at all, so its
 * turns settle exactly as they did before scoped tools existed.
 */
export function createHostTools(ask) {
  const waiting = new Map()
  let available = false

  const answer = ({ call, ...reply }) => {
    waiting.get(call)?.(reply)
    waiting.delete(call)
  }

  const ready = () => {
    available = true
  }

  const call = async (kind, data = {}) => {
    if (!ask || !available) {
      return {
        ok: false,
        code: 'scope-unavailable',
        message: 'This host offers no scoped tools, so no tool ran.'
      }
    }
    const id = randomUUID()
    const { promise, resolve } = Promise.withResolvers()
    waiting.set(id, resolve)
    try {
      await ask({ type: 'tool-request', call: id, kind, ...data })
      return await promise
    } finally {
      waiting.delete(id)
    }
  }

  /** Tells the host a write is parked for the owner; the host opens its card from this alone. */
  const notifyApproval = (data) => {
    if (available) {
      ask?.({ type: 'approval-needed', ...data })
    }
  }

  return {
    call,
    answer,
    notifyApproval,
    ready,
    get available() {
      return available
    }
  }
}
