// A short private connection to one profile's Mercury owner, for the controls you use in Settings.
// It binds no session and grants no tool: it only asks the owner about its own notes and skills,
// and it closes and lets the owner idle as soon as the answer is in.

import type { MercuryOwnerLease } from '../mercury/mercury-owner-lease'
import { MercuryNativeConnection } from '../mercury/mercury-native-connection'
import type { MercuryOwnerOffers } from '../mercury/mercury-owner-offers'
import type { MercuryOwnerSpendMode } from '../mercury/mercury-owner-spend-mode'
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

/**
 * Owners for the learning controls. Each connection is the same authenticated, qualified one a
 * session uses, so once it opens on a lease still serving, the spend mode it verified is reported
 * to `onSpendMode` as a session's would be. An open that failed reports nothing; one whose owner
 * went away meanwhile is closed and refused before anything is asked of it.
 */
export function nativeLearningOwners(
  acquire: (ref: MercuryProfileRef) => Promise<MercuryOwnerLease>,
  open: (lease: MercuryOwnerLease) => Promise<MercuryNativeConnection> = (lease) =>
    MercuryNativeConnection.open(lease),
  onSpendMode?: (ref: MercuryProfileRef, mode: MercuryOwnerSpendMode) => void
): MercuryLearningOwners {
  return {
    async use(ref, run) {
      const lease = await acquire(ref)
      const release = lease.hold('mercury learning controls')
      try {
        const connection = await open(lease)
        try {
          if (lease.retired) {
            throw new Error('The Mercury owner went away while Quirky connected.')
          }
          onSpendMode?.(ref, connection.spendMode)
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
