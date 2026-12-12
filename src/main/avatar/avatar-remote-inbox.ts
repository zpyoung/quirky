import { z } from 'zod'
import {
  AVATAR_INBOX_CAPABILITY,
  AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY
} from '../../shared/avatar/avatar-capability'
import { inboxItemSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_PRESENCE_RENEW_MS,
  AVATAR_PRESENCE_TTL_MS,
  INBOX_ITEM_KIND_VALUES,
  INBOX_ITEM_STATE_VALUES,
  isAvatarItemKind,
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

const OPEN_STATES: readonly InboxItemState[] = ['direct', 'held', 'batched', 'delivered-direct']

type MirrorState = {
  identity: FleetEnvironmentIdentity
  hostId: string
  supported: boolean | null
  /** The source host streams Needs-you-only kinds; probed with `supported`, re-probed until true. */
  directItems: boolean
  cursor: string | null
  subscription: { close(): void } | null
  starting: boolean
  generation: number
  cancelRetry: (() => void) | null
  snapshotIds: Set<string> | null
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
 * renews the avatar's presence lease there while it runs. Each item is keyed by its host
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

  /** Stops mirroring and renewing; ending the leases is the presence release's job. */
  stop(): void {
    this.present = false
    this.running = false
    this.cancelTick?.()
    this.cancelTick = null
    for (const mirror of this.mirrors.values()) {
      this.retire(mirror)
    }
    this.mirrors.clear()
  }

  /** The avatar came up or went down. Up renews at once on every mirrored host; down stops renewing. */
  setPresent(present: boolean): void {
    if (this.present === present) {
      return
    }
    this.present = present
    if (!present) {
      return
    }
    for (const mirror of this.mirrors.values()) {
      if (
        mirror.supported === true &&
        this.deps.environments.availability(mirror.identity) === 'available'
      ) {
        void this.renew(mirror)
      }
    }
    // Held mirrors stranded while the avatar was down wake now that it is back; already-woken
    // items are deduplicated by the inbox, so present toggles never grant a second wake.
    const hostIds = [...this.mirrors.values()]
      .filter((mirror) => mirror.supported === true)
      .map((mirror) => mirror.hostId)
    for (const item of this.deps.stores.inbox.listByState(['held'])) {
      if (hostIds.includes(item.hostId) && isAvatarItemKind(item.kind)) {
        this.deps.onHeld(item)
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
        directItems: false,
        cursor: null,
        subscription: null,
        starting: false,
        generation: 0,
        cancelRetry: null,
        snapshotIds: null
      }
      this.mirrors.set(identity.id, mirror)
    }
    if (this.deps.environments.availability(identity) !== 'available') {
      return
    }
    if (mirror.supported !== true || !mirror.directItems) {
      mirror.supported = await this.advertises(identity, mirror)
      if (!mirror.supported) {
        return
      }
    }
    await this.renew(mirror)
    void this.ensureSubscription(mirror)
  }

  private async advertises(
    identity: FleetEnvironmentIdentity,
    mirror: MirrorState
  ): Promise<boolean> {
    try {
      const response = await this.deps.environments.status(identity)
      const capabilities = response.ok === true ? response.result.capabilities : undefined
      mirror.directItems = capabilities?.includes(AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY) === true
      return capabilities?.includes(AVATAR_INBOX_CAPABILITY) === true
    } catch {
      mirror.directItems = false
      return false
    }
  }

  private async renew(mirror: MirrorState): Promise<void> {
    if (!this.present) {
      return
    }
    try {
      const response = await this.deps.environments.read(mirror.identity, 'avatarInbox.presence', {
        avatarHostId: this.deps.avatarHostId(),
        ttlMs: AVATAR_PRESENCE_TTL_MS
      })
      if (response.ok !== true && response.error.code === 'method_not_found') {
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
    if (mirror.cursor === null) {
      mirror.snapshotIds = new Set<string>()
    }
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
              // An interrupted snapshot must not reconcile on the resume that follows it.
              mirror.snapshotIds = null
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
        if (mirror.snapshotIds !== null) {
          const seen = mirror.snapshotIds
          mirror.snapshotIds = null
          this.reconcileSnapshot(mirror, seen)
        }
        return
      case 'item': {
        mirror.snapshotIds?.add(event.data.item.id)
        mirror.cursor = event.data.cursor
        if (this.isUnknownKind(response.result)) {
          return
        }
        // Needs-you-only kinds mirror only from a host that negotiated direct-items support.
        if (!isAvatarItemKind(event.data.item.kind) && !mirror.directItems) {
          return
        }
        this.apply(mirror, event.data.item)
        return
      }
      case 'gap':
        // its full snapshot follows on this stream and is reconciled by remoteItemId on ready
        mirror.cursor = null
        mirror.snapshotIds = new Set<string>()
    }
  }

  /** A kind this build does not know must not become an `ask` through schema coercion. */
  private isUnknownKind(result: unknown): boolean {
    if (typeof result !== 'object' || result === null || !('item' in result)) {
      return false
    }
    const item = result.item
    if (typeof item !== 'object' || item === null || !('kind' in item)) {
      return false
    }
    const kind = item.kind
    return typeof kind === 'string' && !INBOX_ITEM_KIND_VALUES.some((known) => known === kind)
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
    // A settled or resolved local copy keeps its own verdict; every other copy tracks the source:
    // its content, its resolution, and a terminal or delivered-direct state the source adopted.
    if (existing.state === 'settled' || existing.state === 'resolved') {
      return
    }
    const adopted = ADOPTED_FROM[remote.state]?.includes(existing.state) === true
    const state = adopted ? remote.state : existing.state
    const merged: InboxItem = {
      ...existing,
      kind: remote.kind,
      source: remote.source,
      originalText: remote.originalText,
      floor: remote.floor,
      blocked: remote.blocked,
      informational: remote.informational,
      holdKey: remote.holdKey,
      directNotice: remote.directNotice,
      origin: remote.origin,
      title: remote.title,
      answerOptions: remote.answerOptions,
      command: remote.command,
      context: remote.context,
      summary: remote.summary,
      deadlineAt: remote.deadlineAt,
      state,
      batchId: state === 'delivered-direct' ? null : existing.batchId,
      settledBy: state === 'settled' ? remote.settledBy : existing.settledBy,
      resolution: remote.resolution ?? existing.resolution,
      updatedAt: this.now()
    }
    if (JSON.stringify({ ...merged, updatedAt: existing.updatedAt }) === JSON.stringify(existing)) {
      if (merged.state === 'held' && isAvatarItemKind(merged.kind)) {
        this.deps.onHeld(merged)
      }
      return
    }
    this.announce(inbox.save(merged))
  }

  /** Resolves this host's open mirrors a snapshot no longer carries (purged on the source host). */
  private reconcileSnapshot(mirror: MirrorState, seen: ReadonlySet<string>): void {
    const { inbox } = this.deps.stores
    const stale = inbox
      .listByState(INBOX_ITEM_STATE_VALUES)
      .filter(
        (item) =>
          item.hostId === mirror.hostId &&
          item.remoteItemId !== null &&
          !seen.has(item.remoteItemId) &&
          OPEN_STATES.includes(item.state)
      )
    if (stale.length === 0) {
      return
    }
    const at = this.now()
    inbox.transition(
      stale.map((item) => item.id),
      OPEN_STATES,
      (current) => ({
        ...current,
        state: 'resolved',
        resolution: current.resolution ?? { by: 'source', reason: 'source-gone', at }
      })
    )
    this.deps.onChanged()
  }

  private announce(item: InboxItem): void {
    // Direct kinds are visibility only; they never wake the avatar as an ask.
    if (item.state === 'held' && isAvatarItemKind(item.kind)) {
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
    mirror.snapshotIds = null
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
