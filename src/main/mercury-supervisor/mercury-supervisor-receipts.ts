// How a Bot delivery reads Mercury's own record of one send. Each send's Mercury submission id is
// derived from the identity part of its host message id, which a delivery keeps across attempts, so
// every attempt of one delivery is one submission to the owner and a lost answer is settled by the
// owner's receipt instead of by sending again.

import { createHash } from 'node:crypto'
import type { MercuryStoredAdmission } from '../mercury/mercury-session-store'

const HOST_OPERATION_ID = /^\d{13}-([0-9a-f]{32})$/

/** Mercury's record of a send: null when it holds none, undefined when it can't be asked. */
type AdmissionLookup = (
  sessionId: string,
  clientMessageId: string
) => Promise<MercuryStoredAdmission | null | undefined>

let lookup: AdmissionLookup | null = null

/** The Mercury submission id of a host send; stable across one delivery's attempts. */
export function mercurySubmissionIdFor(clientMessageId: string): string {
  const identity =
    HOST_OPERATION_ID.exec(clientMessageId)?.[1] ??
    createHash('sha256').update(clientMessageId).digest('hex').slice(0, 32)
  return `quirky-submit-${identity}`
}

/** Sends the profile's one-turn gate refused before submitting, by host message id. */
const busy = new Set<string>()

export function noteMercuryTurnBusy(clientMessageId: string): void {
  busy.add(clientMessageId)
}

/** Whether the gate refused this send because another turn was open; asked once per send. */
export function takeMercuryTurnBusy(clientMessageId: string): boolean {
  return busy.delete(clientMessageId)
}

export function bindMercuryAdmissionLookup(next: AdmissionLookup | null): void {
  lookup = next
}

/** Mercury's record of the send, reconciled with its owner: null when it holds none, undefined
 *  when Mercury can't be asked. */
export function mercuryAdmissionFor(
  sessionId: string,
  clientMessageId: string
): Promise<MercuryStoredAdmission | null | undefined> {
  return lookup ? lookup(sessionId, clientMessageId) : Promise.resolve(undefined)
}
