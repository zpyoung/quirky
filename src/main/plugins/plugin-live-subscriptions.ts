import {
  LIVE_RESOURCE_CONTRACT,
  resourceIdentity,
  type ResourceAddress,
  type ResourceCloseReason,
  type ResourceClosed,
  type ResourceFrame
} from '../../packages/plugin-sdk/live-resources'
import {
  liveResourceChangedParams,
  type LiveResourceOpenParams,
  type LiveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import { brokenPosition, type ResourcePosition } from './live-resource-changes'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  authorizeLiveResource,
  checkLiveResourceGrant,
  isScopeDenied,
  readLiveResource,
  type LiveResourceGrant,
  type LiveResourcePorts
} from './plugin-live-resources'
import { holdsProjectGrant } from './plugin-project-scopes'
import { SharedLiveResource } from './shared-live-resource'

/** One view holds at most 512 KiB, so 64 resources bound what the host keeps. */
export const LIVE_SUBSCRIPTION_LIMITS = { perReader: 32, total: 256, resources: 64 } as const

export type LiveResourceViewer = {
  /** The plugin whose declaration and project grants this view relies on. */
  readerKey: string
  /** Who the view is for. Two principals never share a view, even through one plugin. */
  principal: string
  /** False once the caller behind the view lost its own access. Checked before every frame. */
  isCurrent: () => boolean
}

export type LiveResourceSubscription = {
  /** Everything missed since the last frame, as one frame. Null while there is nothing to send. */
  take(): ResourceFrame | null
  release(): void
}

type SubscribeResult =
  | { status: 'subscribed'; subscription: LiveResourceSubscription }
  | Extract<LiveResourceSubscribeResult, { status: 'unavailable' }>

type Subscriber = {
  viewer: LiveResourceViewer
  onReady: () => void
  /** The address its last frame carried, which a reload has to keep or close. */
  address: ResourceAddress
  position: ResourcePosition
  key: string
  shared: SharedLiveResource
  ending: ResourceClosed | null
}

function sharingKey(viewer: LiveResourceViewer, { address, fields }: LiveResourceGrant): string {
  const { readerKey, principal } = viewer
  return JSON.stringify([readerKey, principal, resourceIdentity(address), address.schema, fields])
}

function closed(address: ResourceAddress, reason: ResourceCloseReason): ResourceClosed {
  return { contract: LIVE_RESOURCE_CONTRACT, address, kind: 'closed', reason }
}

/** Shares one upstream read between equivalent viewers, and checks each viewer on its own. */
export class PluginLiveSubscriptions {
  private readonly resources = new Map<string, SharedLiveResource>()
  private readonly subscribers = new Set<Subscriber>()

  constructor(private readonly ports: LiveResourcePorts) {}

  /** `onReady` says that `take` has something. A slow reader takes less often and misses nothing. */
  async subscribe(
    viewer: LiveResourceViewer,
    { since, ...target }: LiveResourceOpenParams,
    onReady: () => void
  ): Promise<SubscribeResult> {
    const reader = this.ports.find(viewer.readerKey)
    if (!reader || !viewer.isCurrent()) {
      throw new Error('scope_denied')
    }
    const access = authorizeLiveResource(reader, target, this.ports)
    if (access.status !== 'granted') {
      return access
    }
    const { grant } = access
    const key = sharingKey(viewer, grant)
    if (this.isFull(viewer.readerKey, key)) {
      return { status: 'unavailable', reason: 'too_many_subscriptions' }
    }
    const subscriber: Subscriber = {
      viewer,
      onReady,
      address: grant.address,
      position: { cursor: since ?? null, run: null, seen: -1 },
      key,
      shared: this.share(key, grant),
      ending: null
    }
    this.subscribers.add(subscriber)
    try {
      const refusal = await this.opened(subscriber)
      if (refusal) {
        this.detach(subscriber)
        return refusal
      }
    } catch (error) {
      this.detach(subscriber)
      throw error
    }
    return {
      status: 'subscribed',
      subscription: {
        take: () => this.take(subscriber),
        release: () => {
          this.detach(subscriber)
          subscriber.ending = null
        }
      }
    }
  }

  /** A provider's word that a resource changed. It carries no data, so the host reads it again. */
  signal(provider: ValidDiscoveredPlugin, input: unknown): void {
    const { projectKey, type, key } = liveResourceChangedParams.parse(input)
    const isDeclared = provider.manifest.contributes.liveResources?.some(
      (resource) => resource.type === type
    )
    if (!isDeclared || !holdsProjectGrant(provider, projectKey, this.ports.projectGrants)) {
      throw new Error('scope_denied')
    }
    for (const shared of this.resources.values()) {
      const { address } = shared.grant
      if (
        address.provider === provider.pluginKey &&
        address.projectKey === projectKey &&
        address.type === type &&
        address.key === key
      ) {
        shared.signal()
      }
    }
  }

  /** Decides again, after any plugin or grant changed, who may keep reading and from which plugin. */
  reconcile(): void {
    for (const subscriber of this.subscribers) {
      const access = this.reauthorize(subscriber)
      if ('ending' in access) {
        this.end(subscriber, access.ending)
        continue
      }
      const key = sharingKey(subscriber.viewer, access.grant)
      if (key === subscriber.key) {
        subscriber.shared.rebind(access.grant)
      } else {
        this.move(subscriber, key, access.grant)
      }
    }
  }

  close(): void {
    this.subscribers.forEach((subscriber) => this.detach(subscriber))
  }

  private isFull(readerKey: string, key: string): boolean {
    const { perReader, total, resources } = LIVE_SUBSCRIPTION_LIMITS
    const own = [...this.subscribers].filter(({ viewer }) => viewer.readerKey === readerKey)
    return (
      own.length >= perReader ||
      this.subscribers.size >= total ||
      (this.resources.size >= resources && !this.resources.has(key))
    )
  }

  private share(key: string, grant: LiveResourceGrant): SharedLiveResource {
    const existing = this.resources.get(key)
    if (existing) {
      existing.rebind(grant)
      return existing
    }
    const shared: SharedLiveResource = new SharedLiveResource(grant, {
      read: (current, since) => readLiveResource(current, since, this.ports),
      onChange: () => this.readersOf(shared).forEach(({ onReady }) => onReady()),
      onEnd: (reason) =>
        this.readersOf(shared).forEach((subscriber) => this.end(subscriber, reason))
    })
    this.resources.set(key, shared)
    return shared
  }

  private readersOf(shared: SharedLiveResource): Subscriber[] {
    return [...this.subscribers].filter((subscriber) => subscriber.shared === shared)
  }

  /** A reload can move a subscriber to another view while it waits for the first one. */
  private async opened(subscriber: Subscriber) {
    for (;;) {
      const { shared } = subscriber
      const refusal = await shared.opened
      if (shared === subscriber.shared) {
        return refusal
      }
    }
  }

  private take(subscriber: Subscriber): ResourceFrame | null {
    const { ending, viewer, shared, position } = subscriber
    if (ending) {
      subscriber.ending = null
      return ending
    }
    if (!this.subscribers.has(subscriber)) {
      return null
    }
    const standing = viewer.isCurrent() ? this.standing(shared.grant) : 'revoked'
    if (standing === 'revoked') {
      this.detach(subscriber)
      return closed(subscriber.address, 'revoked')
    }
    const next =
      standing === 'changing' || shared.isRebinding ? null : shared.changes.after(position)
    if (!next) {
      return null
    }
    subscriber.position = next.position
    subscriber.address = next.frame.address
    return next.frame
  }

  /** While a plugin is `changing` nothing goes out. `reconcile` follows and decides. */
  private standing(grant: LiveResourceGrant): 'granted' | 'changing' | 'revoked' {
    try {
      checkLiveResourceGrant(grant, this.ports)
      return 'granted'
    } catch (error) {
      return isScopeDenied(error) ? 'revoked' : 'changing'
    }
  }

  private reauthorize({
    viewer,
    address
  }: Subscriber): { grant: LiveResourceGrant } | { ending: ResourceCloseReason } {
    const reader = this.ports.find(viewer.readerKey)
    if (!reader || !viewer.isCurrent()) {
      return { ending: 'revoked' }
    }
    try {
      const target = { projectKey: address.projectKey, resource: address }
      const access = authorizeLiveResource(reader, target, this.ports)
      if (access.status === 'granted') {
        return access
      }
      switch (access.reason) {
        case 'replaced':
          return { ending: 'replaced' }
        case 'unsupported_client':
        case 'unsupported_version':
          return { ending: 'unsupported_version' }
        default:
          return { ending: 'revoked' }
      }
    } catch {
      return { ending: 'revoked' }
    }
  }

  /** The version it reads is gone or changed, so its next frame replaces everything it holds. */
  private move(subscriber: Subscriber, key: string, grant: LiveResourceGrant): void {
    const { shared: left, key: leftKey, position } = subscriber
    const shared = this.share(key, grant)
    subscriber.key = key
    subscriber.shared = shared
    subscriber.position = brokenPosition(position.cursor)
    this.closeIfUnread(leftKey, left)
    const endWith = (reason: ResourceCloseReason) => {
      if (subscriber.shared === shared) {
        this.end(subscriber, reason)
      }
    }
    shared.opened.then(
      (refusal) => refusal && endWith(refusal.reason === 'missing' ? 'missing' : 'expired'),
      (error: unknown) => endWith(isScopeDenied(error) ? 'revoked' : 'expired')
    )
  }

  private end(subscriber: Subscriber, reason: ResourceCloseReason): void {
    if (this.subscribers.has(subscriber)) {
      this.detach(subscriber)
      subscriber.ending = closed(subscriber.address, reason)
      subscriber.onReady()
    }
  }

  private detach(subscriber: Subscriber): void {
    if (this.subscribers.delete(subscriber)) {
      this.closeIfUnread(subscriber.key, subscriber.shared)
    }
  }

  private closeIfUnread(key: string, shared: SharedLiveResource): void {
    if (this.readersOf(shared).length === 0) {
      shared.close()
      this.resources.delete(key)
    }
  }
}
