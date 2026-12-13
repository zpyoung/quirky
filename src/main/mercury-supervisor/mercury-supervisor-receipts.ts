// How a Bot delivery reads Mercury's own record of one send. Each send's Mercury submission id is
// derived from its delivery's effect key, so every attempt of one delivery is one submission to the
// owner, and a lost answer is settled by the owner's receipt instead of by sending again.

import { createHash } from 'node:crypto'
import { botDeliveryEffectKey } from '../../shared/bots/bot-delivery-types'
import type { MercuryStoredAdmission } from '../mercury/mercury-session-store'

type AdmissionLookup = (
  sessionId: string,
  clientMessageId: string
) => Promise<MercuryStoredAdmission | null>

let lookup: AdmissionLookup | null = null

/** The Mercury submission id of a host send; stable across one delivery's attempts. */
export function mercurySubmissionIdFor(clientMessageId: string): string {
  const digest = createHash('sha256').update(botDeliveryEffectKey(clientMessageId)).digest('hex')
  return `quirky-submit-${digest.slice(0, 32)}`
}

export function bindMercuryAdmissionLookup(next: AdmissionLookup | null): void {
  lookup = next
}

/** Mercury's record of the send, reconciled with its owner; null when Mercury can't be asked. */
export function mercuryAdmissionFor(
  sessionId: string,
  clientMessageId: string
): Promise<MercuryStoredAdmission | null> {
  return lookup ? lookup(sessionId, clientMessageId) : Promise.resolve(null)
}
