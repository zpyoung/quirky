import { QuirkyRuntimeWithApplyLayout } from './terminal-layout-application'

export abstract class QuirkyRuntimeWithHandleMobileSubscribe extends QuirkyRuntimeWithApplyLayout {
  protected abstract handleMobileSubscribeInternal(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number }
  ): Promise<boolean>

  // Why: server-side auto-fit on mobile subscribe. The runtime is the single
  // source of truth — the mobile client just passes its viewport and the runtime
  // decides whether to resize. This eliminates the measure→RPC→resubscribe
  // pipeline that caused race conditions.
  //
  // Multi-mobile keying: each subscriber lives in `mobileSubscribers[ptyId]`'s
  // inner map under its own clientId. Phone B subscribing does not overwrite
  // phone A's record — both stay until each unsubscribes.
  //
  // Subscribe-in-desktop-mode rule: a subscribe with displayMode='desktop' is
  // a passive watch; it does NOT take the floor. The driver remains
  // `idle`/`desktop`. The lock banner is reserved for actual mobile
  // interaction (input/resize/setDisplayMode/auto-or-phone subscribe).
  async handleMobileSubscribe(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    reopenId?: string
  ): Promise<boolean> {
    if (viewport && reopenId) {
      const key = `${clientId}:${reopenId}`
      let accepted = this.acceptedMobileReopens.get(ptyId)
      if (!accepted) {
        accepted = new Set()
        this.acceptedMobileReopens.set(ptyId, accepted)
      }
      if (!accepted.has(key)) {
        // A lost subscribe reply may replay an already-admitted gesture after a new Restore.
        if (accepted.size >= 32) {
          for (const oldest of accepted) {
            accepted.delete(oldest)
            break
          }
        }
        accepted.add(key)
        if (this.mobileDisplayModes.get(ptyId) === 'restored') {
          this.mobileDisplayModes.delete(ptyId)
        }
      }
    }
    try {
      return await this.handleMobileSubscribeInternal(ptyId, clientId, viewport)
    } finally {
      // Every subscribe path mutates mobileSubscribers — resync the daemon
      // background mark once, whatever branch returned.
      this.notifyRemoteTerminalViewPresenceChanged(ptyId)
    }
  }
}
