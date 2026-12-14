import type { MercuryStoredAdmission } from './mercury-session-store'

/** How a chat's turns ended when asked to stop: `unknown` when Quirky couldn't confirm it. */
export type MercuryTurnStop = 'idle' | 'stopped' | 'unknown'

export type MercuryStoppableChat = {
  admissions(): MercuryStoredAdmission[]
  cancel(submissionId: string): Promise<void>
}

const POLL_MS = 200

/**
 * Stops every turn a chat has queued or running, delegated children inside it included, and waits
 * up to `waitMs` for the owner to settle each one. A stop that failed, a turn that hasn't settled,
 * or one the owner holds as unknown reads `unknown`: the owner may still be running it, and
 * whatever it already started outside the chat isn't undone either way.
 */
export async function stopAndConfirmChatTurns(
  chat: MercuryStoppableChat,
  waitMs: number
): Promise<MercuryTurnStop> {
  const pending = chat
    .admissions()
    .filter(({ state }) => state !== 'terminal')
    .map(({ submissionId }) => submissionId)
  if (pending.length === 0) {
    return 'idle'
  }
  const sent = await Promise.allSettled(pending.map((submissionId) => chat.cancel(submissionId)))
  const deadline = Date.now() + waitMs
  const unsettled = (): boolean => {
    const states = new Map(chat.admissions().map((entry) => [entry.submissionId, entry.state]))
    return pending.some((submissionId) => states.get(submissionId) !== 'terminal')
  }
  while (unsettled() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  return sent.some(({ status }) => status === 'rejected') || unsettled() ? 'unknown' : 'stopped'
}
