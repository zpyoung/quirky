const BASE_RELAY_DELAY_MS = 1_000
const MAX_RELAY_DELAY_MS = 30_000
export const FEDERATION_RELAY_WAIT_REARM_MS = 15_000

export function federationRelayRetryDelayMs(failures: number): number {
  return Math.min(MAX_RELAY_DELAY_MS, BASE_RELAY_DELAY_MS * 2 ** failures)
}

type RelayState = {
  environmentId: string
  failures: number
  timer: ReturnType<typeof setTimeout> | undefined
  due: number
  running: boolean
  rerun: boolean
}

type SyncOutcome = 'synced' | 'failed' | 'ended'

export class FederationRelayScheduler {
  private readonly relays = new Map<string, RelayState>()

  constructor(
    private readonly sync: (dispatchId: string, environmentId: string) => Promise<SyncOutcome>
  ) {}

  ensure(dispatchId: string, environmentId: string, rearm: boolean): void {
    const current = this.relays.get(dispatchId)
    if (current) {
      if (rearm) {
        this.wake(dispatchId, current)
      }
      return
    }
    const relay: RelayState = {
      environmentId,
      failures: 0,
      timer: undefined,
      due: 0,
      running: false,
      rerun: false
    }
    this.relays.set(dispatchId, relay)
    void this.run(dispatchId, relay)
  }

  environmentVerified(environmentId: string): void {
    for (const [dispatchId, relay] of this.relays) {
      if (relay.environmentId === environmentId && relay.failures > 0) {
        relay.failures = 0
        this.wake(dispatchId, relay)
      }
    }
  }

  noteSynced(dispatchId: string): void {
    const relay = this.relays.get(dispatchId)
    if (!relay || relay.running || relay.failures === 0) {
      return
    }
    relay.failures = 0
    if (relay.due > Date.now() + BASE_RELAY_DELAY_MS) {
      this.schedule(dispatchId, relay, BASE_RELAY_DELAY_MS)
    }
  }

  reset(): void {
    for (const relay of this.relays.values()) {
      clearTimeout(relay.timer)
    }
    this.relays.clear()
  }

  private wake(dispatchId: string, relay: RelayState): void {
    if (relay.running) {
      relay.rerun = true
    } else {
      this.schedule(dispatchId, relay, 0)
    }
  }

  private schedule(dispatchId: string, relay: RelayState, delayMs: number): void {
    clearTimeout(relay.timer)
    relay.due = Date.now() + delayMs
    relay.timer = setTimeout(() => void this.run(dispatchId, relay), delayMs)
    relay.timer.unref?.()
  }

  private async run(dispatchId: string, relay: RelayState): Promise<void> {
    if (this.relays.get(dispatchId) !== relay) {
      return
    }
    relay.timer = undefined
    relay.running = true
    const outcome = await this.sync(dispatchId, relay.environmentId).catch(
      (): SyncOutcome => 'failed'
    )
    relay.running = false
    if (this.relays.get(dispatchId) !== relay) {
      return
    }
    if (outcome === 'ended') {
      this.relays.delete(dispatchId)
      return
    }
    relay.failures = outcome === 'synced' ? 0 : relay.failures + 1
    const delayMs = relay.rerun ? 0 : federationRelayRetryDelayMs(relay.failures)
    relay.rerun = false
    this.schedule(dispatchId, relay, delayMs)
  }
}
