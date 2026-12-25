// What stopping a profile reports when a step of it fails: every step still runs, and the error
// names the ones that didn't complete instead of claiming the profile stopped.

import type { MercuryProfileServiceDeps } from './mercury-profile-service'
import { mercuryProfileKey, type MercuryProfileRef } from './mercury-profile-store'

/** A step of stopping a profile that didn't complete. */
export type MercuryStopStep = 'pause' | 'sessions' | 'routes' | 'owner' | 'spend-record'

const STOP_STEP_TEXT: Record<MercuryStopStep, string> = {
  pause: 'mark it paused',
  sessions: 'close its chats',
  routes: 'end its provider routes',
  owner: 'confirm its Mercury owner stopped',
  'spend-record': 'write the pause to the spending record'
}

/** Stopping a profile ran every step it could, but these failed; nothing was retried. */
export class MercuryStopIncompleteError extends Error {
  constructor(
    readonly failed: { step: MercuryStopStep; error: unknown }[],
    readonly ownerStopped: boolean
  ) {
    const steps = failed.map(({ step }) => STOP_STEP_TEXT[step]).join(', ')
    const detail = failed
      .map(({ error }) => (error instanceof Error ? error.message : String(error)))
      .join('; ')
    super(
      `${ownerStopped ? 'Mercury stopped this profile' : 'Mercury could not confirm this profile stopped'}, but could not ${steps}: ${detail}`
    )
  }
}

/** Every step runs even when an earlier one failed, so one fault never leaves an owner serving. */
export async function stopMercuryProfile(
  deps: Pick<MercuryProfileServiceDeps, 'closeSessions' | 'relay' | 'retireOwner'>,
  ref: MercuryProfileRef
): Promise<{ failed: { step: MercuryStopStep; error: unknown }[]; ownerStopped: boolean }> {
  const failed: { step: MercuryStopStep; error: unknown }[] = []
  await deps.closeSessions(ref).catch((error: unknown) => {
    failed.push({ step: 'sessions', error })
  })
  try {
    deps.relay.revokeProfile(mercuryProfileKey(ref))
  } catch (error) {
    failed.push({ step: 'routes', error })
  }
  const ownerStopped = await deps.retireOwner(ref).then(
    () => true,
    (error: unknown) => {
      failed.push({ step: 'owner', error })
      return false
    }
  )
  return { failed, ownerStopped }
}

/** Ends billing at once, then the owner, since a running one never gets another route. Its chats
 *  stay open and resume on the next owner. */
export async function revokeAndRetireOwner(
  deps: Pick<MercuryProfileServiceDeps, 'relay' | 'retireOwner'>,
  ref: MercuryProfileRef
): Promise<void> {
  deps.relay.revokeProfile(mercuryProfileKey(ref))
  await deps.retireOwner(ref).catch((error: unknown) => {
    throw new MercuryStopIncompleteError([{ step: 'owner', error }], false)
  })
}
