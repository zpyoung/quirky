// A short private connection to one profile's Mercury owner, for the controls you use in Settings.
// It binds no session and grants no tool: it only asks the owner about its own notes and skills,
// and it closes and lets the owner idle as soon as the answer is in.

import type { MercuryOwnerLease } from '../mercury/mercury-owner-lease'
import { MercuryNativeConnection } from '../mercury/mercury-native-connection'
import type { MercuryOwnerOffers } from '../mercury/mercury-owner-offers'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'

export type MercuryLearningOwner = {
  offers: MercuryOwnerOffers
  /** Whether this owner binds sessions to Quirky's grants, which is where opt-ins apply. */
  bindsSessions: boolean
  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<Record<string, unknown>>
}

export type MercuryLearningOwners = {
  use<T>(ref: MercuryProfileRef, run: (owner: MercuryLearningOwner) => Promise<T>): Promise<T>
}

export function nativeLearningOwners(
  acquire: (ref: MercuryProfileRef) => Promise<MercuryOwnerLease>,
  open: (lease: MercuryOwnerLease) => Promise<MercuryNativeConnection> = (lease) =>
    MercuryNativeConnection.open(lease)
): MercuryLearningOwners {
  return {
    async use(ref, run) {
      const lease = await acquire(ref)
      const release = lease.hold('mercury learning controls')
      try {
        const connection = await open(lease)
        try {
          return await run({
            offers: connection.offers,
            bindsSessions: lease.runtime.mcpSessionBinding !== null,
            request: (method, params, timeoutMs) => connection.request(method, params, timeoutMs)
          })
        } finally {
          connection.close('learning-done')
        }
      } finally {
        release()
        lease.release()
      }
    }
  }
}
