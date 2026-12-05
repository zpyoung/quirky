import { z } from 'zod'
import { AVATAR_INBOX_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { inboxItemSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_PRESENCE_RENEW_MS,
  AVATAR_PRESENCE_TTL_MS,
  type InboxItem,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { toRuntimeExecutionHostId } from '../../shared/execution-host'
import type { RuntimeRpcResponse } from '../../shared/runtime-rpc-envelope'
import type {
  FleetEnvironmentIdentity,
  FleetEnvironmentTransport
} from '../fork-heimdall/fleet-environment-transport'
import { createTimeOrderedId } from '../time-ordered-id'
import { unrefTimer } from './avatar-runtime-ports'
import type { AvatarStores } from './avatar-stores'

const SUBSCRIBE_RETRY_MS = 1_000

const subscribeEventSchema = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('ready'), cursor: z.string() }),
  z.looseObject({ kind: z.literal('item'), item: inboxItemSchema, cursor: z.string() }),
  z.looseObject({ kind: z.literal('gap') })
])

/** An open item takes the source host's verdict; an item already settled or resolved here keeps its own. */
const ADOPTED_FROM: Partial<Record<InboxItemState, readonly InboxItemState[]>> = {
  resolved: ['direct', 'held', 'batched', 'delivered-direct'],
  settled: ['direct', 'held', 'batched', 'delivered-direct'],
  // a batched item's own pass learns this from the host's release answer
  'delivered-direct': ['direct', 'held']
}

type MirrorState = {
  identity: FleetEnvironmentIdentity
  hostId: string
  supported: boolean | null
  /** A presence lease this host granted and we haven't ended. */
  leased: boolean
  cursor: string | null
  subscription: { close(): void } | null
  starting: boolean
  generation: number
  cancelRetry: (() => void) | null
}

export type AvatarRemoteInboxDeps = {
  environments: FleetEnvironmentTransport
  stores: Pick<AvatarStores, 'inbox'>
  /** This host's id as paired hosts know the avatar. */
  avatarHostId(): string
  /** A mirrored item that is held for the avatar. */
  onHeld(item: InboxItem): void
  /** A mirrored item changed state, e.g. resolved on its source host. */
  onChanged(): void
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => () => void
  warn?: (message: string, fields: Record<string, unknown>) => void
}

/**
 * Mirrors the hold of every paired host that has `avatar-inbox.v1` into this host's inbox, and
 * keeps the avatar's presence lease alive there while it runs. Each item is keyed by its host
 * and `remoteItemId`, so a replay after a reconnect or a gap updates the one copy and an item
 * delivered directly meanwhile is never passed again. Older hosts are skipped.
 */
export class AvatarRemoteInbox {
  private readonly mirrors = new Map<string, MirrorState>()
  private present = false
  private running = false
  private cancelTick: (() => void) | null = null

  constructor(private readonly deps: AvatarRemoteInboxDeps) {}

  /** Starts mirroring; renewals and host discovery then run every `AVATAR_PRESENCE_RENEW_MS`. */
  start(): void {
    if (this.running) {
      return
    }
    this.running = true
    this.tick()
  }

  /** Stops mirroring and, if the avatar was present, ends its leases so hosts deliver directly. */
  stop(): void {
    if (this.present) {
      this.setPresent(false)
    }
    this.running = false
    this.cancelTick?.()
    this.cancelTick = null
    for (const mirror of this.mirrors.values()) {
      this.retire(mirror)
    }
    this.mirrors.clear()
  }

  /** The avatar came up or went down. Down sends a zero TTL, so each host delivers what it holds at once. */
  setPresent(present: boolean): void {
    if (this.present === present) {
      return
    }
    this.present = present
    for (const mirror of this.mirrors.values()) {
      if (
        mirror.supported === true &&
        this.deps.environments.availability(mirror.identity) === 'available'
      ) {
        void this.renew(mirror)
      }
    }
  }

  private tick(): void {
    this.cancelTick?.()
    if (!this.running) {
      return
    }
    void this.sync()
      .catch((error: unknown) => this.warn('paired hosts could not be mirrored', { error }))
      .finally(() => {
        if (this.running) {
          this.cancelTick = this.timer(() => this.tick(), AVATAR_PRESENCE_RENEW_MS)
        }
      })
  }

  private async sync(): Promise<void> {
    let identities: FleetEnvironmentIdentity[]
    try {
      identities = this.deps.environments.list()
    } catch {
      identities = []
    }
    const kept = new Set(identities.map((identity) => identity.id))
    for (const [id, mirror] of this.mirrors) {
      if (!kept.has(id)) {
        this.retire(mirror)
        this.mirrors.delete(id)
      }
    }
    await Promise.all(identities.map((identity) => this.syncOne(identity)))
  }

  private async syncOne(identity: FleetEnvironmentIdentity): Promise<void> {
    let mirror = this.mirrors.get(identity.id)
    if (mirror && mirror.identity.pairingRevision !== identity.pairingRevision) {
      this.retire(mirror)
      mirror = undefined
    }
    if (!mirror) {
      mirror = {
        identity,
        hostId: toRuntimeExecutionHostId(identity.id),
        supported: null,
        leased: false,
        cursor: null,
        subscription: null,
        starting: false,
        generation: 0,
        cancelRetry: null
      }
      this.mirrors.set(identity.id, mirror)
    }
    if (this.deps.environments.availability(identity) !== 'available') {
      return
    }
    if (mirror.supported !== true) {
      mirror.supported = await this.advertises(identity)
      if (!mirror.supported) {
        return
      }
    }
    await this.renew(mirror)
    void this.ensureSubscription(mirror)
  }

  private async advertises(identity: FleetEnvironmentIdentity): Promise<boolean> {
    try {
      const response = await this.deps.environments.status(identity)
      return (
        response.ok === true &&
        response.result.capabilities?.includes(AVATAR_INBOX_CAPABILITY) === true
      )
    } catch {
      return false
    }
  }

  /** Renews the lease while present; once absent, ends a lease this host still holds. */
  private async renew(mirror: MirrorState): Promise<void> {
    const present = this.present
    if (!present && !mirror.leased) {
      return
    }
    try {
      const response = await this.deps.environments.read(mirror.identity, 'avatarInbox.presence', {
        avatarHostId: this.deps.avatarHostId(),
        ttlMs: present ? AVATAR_PRESENCE_TTL_MS : 0
      })
      if (response.ok === true) {
        mirror.leased = present
      } else if (response.error.code === 'method_not_found') {
        mirror.supported = false
      }
    } catch (error) {
      this.warn('presence could not be renewed on a paired host', {
        hostId: mirror.hostId,
        error
      })
    }
  }

  private async ensureSubscription(mirror: MirrorState): Promise<void> {
    if (!this.running || mirror.subscription !== null || mirror.starting || !mirror.supported) {
      return
    }
    mirror.starting = true
    const generation = ++mirror.generation
    const current = () =>
      this.running &&
      this.mirrors.get(mirror.identity.id) === mirror &&
      mirror.generation === generation
    try {
      const subscription = await this.deps.environments.subscribe(
        mirror.identity,
        'avatarInbox.subscribe',
        mirror.cursor === null ? {} : { after: mirror.cursor },
        {
          onResponse: (response) => {
            if (current()) {
              this.consume(mirror, response)
            }
          },
          onError: () => undefined,
          onClose: () => {
            if (current()) {
              mirror.subscription = null
              this.scheduleRetry(mirror)
            }
          }
        }
      )
      if (!current()) {
        subscription.close()
        return
      }
      mirror.subscription = subscription
    } catch {
      if (current()) {
        this.scheduleRetry(mirror)
      }
    } finally {
      if (mirror.generation === generation) {
        mirror.starting = false
      }
    }
  }

  private consume(mirror: MirrorState, response: RuntimeRpcResponse<unknown>): void {
    if (response.ok !== true) {
      if (response.error.code === 'method_not_found') {
        mirror.supported = false
        this.closeSubscription(mirror)
      }
      return
    }
    const event = subscribeEventSchema.safeParse(response.result)
    if (!event.success) {
      return
    }
    switch (event.data.kind) {
      case 'ready':
        mirror.cursor = event.data.cursor
        return
      case 'item':
        this.apply(mirror, event.data.item)
        mirror.cursor = event.data.cursor
        return
      case 'gap':
        // the host can't replay from our cursor: start over and reconcile by remoteItemId
        mirror.cursor = null
        this.closeSubscription(mirror)
        void this.ensureSubscription(mirror)
    }
  }

  /** Records the host's item under one local copy, adopting the host's terminal states. */
  private apply(mirror: MirrorState, remote: InboxItem): void {
    const { inbox } = this.deps.stores
    const existing = inbox.findRemote(mirror.hostId, remote.id)
    if (existing === null) {
      const now = this.now()
      const saved = inbox.save({
        ...remote,
        id: createTimeOrderedId('itm_', now),
        hostId: mirror.hostId,
        remoteItemId: remote.id,
        batchId: null,
        createdAt: remote.createdAt,
        updatedAt: now
      })
      this.announce(saved)
      return
    }
    const from = ADOPTED_FROM[remote.state]
    if (from !== undefined && from.includes(existing.state)) {
      const [changed] = inbox.transition([existing.id], from, (current) => ({
        ...current,
        state: remote.state,
        ...(remote.state === 'delivered-direct' ? { batchId: null } : {})
      }))
      if (changed) {
        this.announce(changed)
      }
      return
    }
    if (existing.state === 'held') {
      this.deps.onHeld(existing)
    }
  }

  private announce(item: InboxItem): void {
    if (item.state === 'held') {
      this.deps.onHeld(item)
    } else {
      this.deps.onChanged()
    }
  }

  private scheduleRetry(mirror: MirrorState): void {
    if (mirror.cancelRetry !== null || !this.running) {
      return
    }
    mirror.cancelRetry = this.timer(() => {
      mirror.cancelRetry = null
      if (this.mirrors.get(mirror.identity.id) === mirror) {
        void this.ensureSubscription(mirror)
      }
    }, SUBSCRIBE_RETRY_MS)
  }

  private closeSubscription(mirror: MirrorState): void {
    mirror.generation += 1
    mirror.starting = false
    const subscription = mirror.subscription
    mirror.subscription = null
    subscription?.close()
  }

  private retire(mirror: MirrorState): void {
    mirror.cancelRetry?.()
    mirror.cancelRetry = null
    this.closeSubscription(mirror)
  }

  private timer(run: () => void, delayMs: number): () => void {
    return (this.deps.setTimer ?? unrefTimer)(run, delayMs)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    if (this.deps.warn) {
      this.deps.warn(message, fields)
    } else {
      console.warn(`[avatar] ${message}`, fields)
    }
  }
}
