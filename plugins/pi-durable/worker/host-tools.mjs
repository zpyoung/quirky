import { randomUUID } from 'node:crypto'

/**
 * The worker's side of the host's scoped tools, shaped like the model relay: ask by one frame,
 * answered by a command with the same call id. The worker holds no workspace path and no grant;
 * the host resolves both again for every request it answers.
 */
export function createHostTools(ask) {
  const waiting = new Map()

  const answer = ({ call, ...reply }) => {
    waiting.get(call)?.(reply)
    waiting.delete(call)
  }

  const call = async (kind, data = {}) => {
    if (!ask) {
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
  const notifyApproval = (data) => ask?.({ type: 'approval-needed', ...data })

  return { call, answer, notifyApproval }
}
