// How a Bot delivery reads Mercury's own record of one send. Each send's Mercury submission id is
// derived from the identity part of its host message id, which a delivery keeps across attempts, so
// every attempt of one delivery is one submission to the owner and a lost answer is settled by the
// owner's receipt instead of by sending again. The same record tells whether a chat holds a turn
// whose outcome Mercury lost, which refuses every send but yours.

import { createHash } from 'node:crypto'
import type { MercuryStoredAdmission } from '../mercury/mercury-session-store'

const HOST_OPERATION_ID = /^\d{13}-([0-9a-f]{32})$/

/** Mercury's record of a chat's sends; undefined when it can't be asked. */
type AdmissionLookup = (sessionId: string) => Promise<MercuryStoredAdmission[] | undefined>

let lookup: AdmissionLookup | null = null

/** The Mercury submission id of a host send; stable across one delivery's attempts. */
export function mercurySubmissionIdFor(clientMessageId: string): string {
  const identity =
    HOST_OPERATION_ID.exec(clientMessageId)?.[1] ??
    createHash('sha256').update(clientMessageId).digest('hex').slice(0, 32)
  return `quirky-submit-${identity}`
}

export function bindMercuryAdmissionLookup(next: AdmissionLookup | null): void {
  lookup = next
}

/** Mercury's record of the send, reconciled with its owner: null when it holds none, undefined
 *  when Mercury can't be asked. */
export async function mercuryAdmissionFor(
  sessionId: string,
  clientMessageId: string
): Promise<MercuryStoredAdmission | null | undefined> {
  const submissionId = mercurySubmissionIdFor(clientMessageId)
  const admissions = await lookup?.(sessionId)
  return admissions && (admissions.find((entry) => entry.submissionId === submissionId) ?? null)
}

/** Whether the chat holds a turn whose outcome Mercury lost, which only your next message there
 *  settles. */
export async function mercuryChatHoldsLostTurn(sessionId: string): Promise<boolean> {
  const admissions = await lookup?.(sessionId)
  return admissions?.some((entry) => entry.state === 'unknown') === true
}
