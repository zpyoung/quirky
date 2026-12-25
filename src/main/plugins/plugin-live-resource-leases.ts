import { randomUUID } from 'node:crypto'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import {
  liveResourceNextParams,
  liveResourceOpenParams,
  liveResourceReleaseParams,
  type LiveResourceNextResult,
  type LiveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { openLiveResource, type LiveResourcePorts } from './plugin-live-resources'
import { PluginLiveSubscriptions, type LiveResourceSubscription } from './plugin-live-subscriptions'

/** How long a worker may go without asking for the next frame before its subscription ends. */
export const LIVE_SUBSCRIPTION_LEASE_MS = 60_000

type Lease = {
  pluginKey: string
  generation?: string
  projectKey: string
  principal: string
  subscription: LiveResourceSubscription
  timer?: ReturnType<typeof setTimeout>
  /** Ends the wait of the running `next`, if there is one. */
  signal: { wake?: () => void }
}
type Call = { check: () => void; caller?: PluginInvocation }

function principalOf(caller: PluginInvocation | undefined): string {
  if (!caller) {
    throw new Error('scope_denied')
  }
  return JSON.stringify([caller.kind, caller.subject])
}

/** Answers plugin workers. They ask for each frame, so one that stops asking holds nothing. */
export class PluginLiveResourceLeases {
  private readonly subscriptions: PluginLiveSubscriptions
  private readonly leases = new Map<string, Lease>()

  constructor(private readonly ports: LiveResourcePorts) {
    this.subscriptions = new PluginLiveSubscriptions(ports)
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: string,
    input: unknown,
    call: Call
  ): Promise<unknown> {
    switch (method) {
      case 'liveResources.open':
        return openLiveResource(plugin, input, this.ports, call.check)
      case 'liveResources.subscribe':
        return this.subscribe(plugin, input, call)
      case 'liveResources.next':
        return this.next(plugin, input, call)
      case 'liveResources.release': {
        const { projectKey, subscription } = liveResourceReleaseParams.parse(input)
        if (this.held(plugin, projectKey, subscription, call.caller)) {
          this.end(subscription)
        }
        return null
      }
      case 'liveResources.changed':
        this.subscriptions.signal(plugin, input)
        return null
      default:
        throw new Error('unsupported_contract')
    }
  }

  /** Call after the approved plugins, their generations or their project grants changed. */
  reconcile(): void {
    for (const [id, { pluginKey, generation }] of this.leases) {
      // The new worker never saw this ID, so nothing can ask for its frames again.
      if (this.ports.find(pluginKey)?.generation !== generation) {
        this.end(id)
      }
    }
    this.subscriptions.reconcile()
  }

  close(): void {
    for (const id of this.leases.keys()) {
      this.end(id)
    }
    this.subscriptions.close()
  }

  private async subscribe(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    { check, caller }: Call
  ): Promise<LiveResourceSubscribeResult> {
    const target = liveResourceOpenParams.parse(input)
    const principal = principalOf(caller)
    const { pluginKey, generation } = plugin
    const signal: Lease['signal'] = {}
    check()
    const result = await this.subscriptions.subscribe(
      {
        readerKey: pluginKey,
        principal,
        isCurrent: () => this.ports.find(pluginKey)?.generation === generation
      },
      target,
      () => signal.wake?.()
    )
    if (result.status !== 'subscribed') {
      return result
    }
    const { subscription } = result
    try {
      check()
    } catch (error) {
      subscription.release()
      throw error
    }
    const id = randomUUID()
    const { projectKey } = target
    this.leases.set(id, { pluginKey, generation, projectKey, principal, subscription, signal })
    this.extend(id)
    return { status: 'subscribed', subscription: id }
  }

  private async next(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    { check, caller }: Call
  ): Promise<LiveResourceNextResult> {
    const { projectKey, subscription: id, waitMs } = liveResourceNextParams.parse(input)
    const lease = this.held(plugin, projectKey, id, caller)
    if (!lease) {
      return { status: 'ended' }
    }
    clearTimeout(lease.timer)
    try {
      // Checked before every take, so a frame never goes to a command that already ended.
      check()
      let frame = lease.subscription.take()
      if (!frame) {
        await waitForWake(lease.signal, waitMs)
        check()
        frame = lease.subscription.take()
      }
      if (frame?.kind === 'closed') {
        this.end(id)
      }
      return frame ? { status: 'frame', frame } : { status: 'waiting' }
    } finally {
      this.extend(id)
    }
  }

  /** The same answer for an ID that ended and one that belongs to someone else. */
  private held(
    { pluginKey, generation }: ValidDiscoveredPlugin,
    projectKey: string,
    id: string,
    caller: PluginInvocation | undefined
  ): Lease | null {
    const lease = this.leases.get(id)
    return lease &&
      lease.pluginKey === pluginKey &&
      lease.generation === generation &&
      lease.projectKey === projectKey &&
      lease.principal === principalOf(caller)
      ? lease
      : null
  }

  private extend(id: string): void {
    const lease = this.leases.get(id)
    if (lease) {
      clearTimeout(lease.timer)
      lease.timer = setTimeout(() => this.end(id), LIVE_SUBSCRIPTION_LEASE_MS)
      lease.timer.unref()
    }
  }

  private end(id: string): void {
    const lease = this.leases.get(id)
    if (lease) {
      this.leases.delete(id)
      clearTimeout(lease.timer)
      lease.subscription.release()
      lease.signal.wake?.()
    }
  }
}

/** One call waits at a time. A newer one takes over, so repeated calls can't pile up. */
function waitForWake(signal: Lease['signal'], waitMs: number): Promise<void> {
  signal.wake?.()
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer)
      if (signal.wake === wake) {
        signal.wake = undefined
      }
      resolve()
    }
    const timer = setTimeout(wake, waitMs)
    signal.wake = wake
  })
}
