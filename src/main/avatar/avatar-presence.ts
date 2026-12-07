import { AVATAR_PRESENCE_RENEW_MS, AVATAR_PRESENCE_TTL_MS } from '../../shared/avatar/avatar-types'
import type { AvatarPresenceLease } from './avatar-hold'
import { unrefTimer, type AvatarPresencePort } from './avatar-runtime-ports'

export type AvatarPresenceDeps = {
  /** This host's hold, or null before startup builds it. */
  localHold(): { setPresence(lease: AvatarPresenceLease | null): void } | null
  remote: { setPresent(present: boolean): void }
  /** Ends the lease here and on every paired host at once. */
  release: AvatarPresencePort
  avatarHostId(): string
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => () => void
}

/**
 * The avatar's presence on every host. While it runs, this host's lease is renewed every
 * `AVATAR_PRESENCE_RENEW_MS` with an `AVATAR_PRESENCE_TTL_MS` expiry, and so is each paired
 * host's; a sleeping Mac stops renewing, so leases lapse within the TTL and hosts notify you
 * directly. Going down ends every lease at once through `release`.
 */
export class AvatarPresence implements AvatarPresencePort {
  private present = false
  private cancelRenew: (() => void) | null = null

  constructor(private readonly deps: AvatarPresenceDeps) {}

  setPresent(present: boolean): void {
    this.deps.remote.setPresent(present)
    if (!present) {
      this.present = false
      this.cancelRenew?.()
      this.cancelRenew = null
      // also a lease a previous run left behind, so nothing waits for it to lapse
      this.deps.release.setPresent(false)
      return
    }
    if (!this.present) {
      this.present = true
      this.renewLocal()
    }
  }

  dispose(): void {
    this.cancelRenew?.()
    this.cancelRenew = null
  }

  private renewLocal(): void {
    if (!this.present) {
      return
    }
    const now = this.deps.now?.() ?? Date.now()
    this.deps.localHold()?.setPresence({
      avatarHostId: this.deps.avatarHostId(),
      expiresAt: now + AVATAR_PRESENCE_TTL_MS
    })
    this.cancelRenew = (this.deps.setTimer ?? unrefTimer)(
      () => this.renewLocal(),
      AVATAR_PRESENCE_RENEW_MS
    )
  }
}
