import { z } from 'zod'
import {
  AVATAR_INBOX_CAPABILITY,
  AVATAR_INBOX_LIAISON_RULES_CAPABILITY,
  AVATAR_INBOX_TRACKED_WORK_CAPABILITY
} from '../../shared/avatar/avatar-capability'
import { guidesPairedLiaison } from '../../shared/avatar/avatar-rules'
import { inboxItemSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_PRESENCE_RENEW_MS,
  AVATAR_PRESENCE_TTL_MS,
  type AvatarRule,
  type InboxItem,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { toRuntimeExecutionHostId } from '../../shared/execution-host'
import type { RuntimeRpcResponse } from '../../shared/runtime-rpc-envelope'
import {
  AvatarLiaisonRulesRequestSchema,
  type AvatarLiaisonRulesRequest
} from '../../shared/rpc-contract/avatar-params'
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
  z.looseObject({ kind: z.literal('gap') }),
  AvatarLiaisonRulesRequestSchema
])

const activeWorkstreamSchema = z.looseObject({
  workstream: z.looseObject({
    id: z.string(),
    archivedAt: z.null(),
    settings: z.looseObject({ liaisonEnabled: z.literal(true) })
  })
})

/** An open item takes the source host's verdict; an item already settled or resolved here keeps its own. */
const ADOPTED_FROM: Partial<Record<InboxItemState, readonly InboxItemState[]>> = {
  resolved: ['direct', 'held', 'batched', 'delivered-direct'],
  settled: ['direct', 'held', 'batched', 'delivered-direct'],
  'delivered-direct': ['direct', 'held']
}

type MirrorState = {
  identity: FleetEnvironmentIdentity
  hostId: string
  supported: boolean | null
  tracksWork: boolean
  supportsLiaisonRules: boolean
  renewPending: boolean
  renewFlight: Promise<void> | null
  cursor: string | null
  subscription: { close(): void } | null
  starting: boolean
  generation: number
  leaseAcceptedUntil: number
  cancelRetry: (() => void) | null
}

export type AvatarRemoteInboxDeps = {
  environments: FleetEnvironmentTransport
  stores: Pick<AvatarStores, 'inbox' | 'targets'>
  liveRules?(): readonly AvatarRule[]
  /** This host's id as paired hosts know the avatar. */
  avatarHostId(): string
  /** A mirrored item that is held for the avatar. */
  onHeld(item: InboxItem): void
  onNativeFallback?(item: InboxItem): void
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
  private cancelDrain: (() => void) | null = null
  private stopTargetWatch: (() => void) | null = null

  constructor(private readonly deps: AvatarRemoteInboxDeps) {}

  /** Starts mirroring; renewals and host discovery then run every `AVATAR_PRESENCE_RENEW_MS`. */
  start(): void {
    this.cancelDrain?.()
    this.cancelDrain = null
    if (this.running) {
      return
    }
    this.running = true
    this.stopTargetWatch = this.deps.stores.targets.onTouch(({ target }) => {
      if (!this.present || (target.kind !== 'automation' && target.kind !== 'worktree')) {
        return
      }
      for (const mirror of this.mirrors.values()) {
        if (
          mirror.tracksWork &&
          mirror.hostId === target.hostId &&
          this.deps.environments.availability(mirror.identity) === 'available'
        ) {
          void this.renew(mirror)
          return
        }
      }
    })
    this.tick()
  }

  /** Keep watching held native items while their owner releases the lease. Never renew it. */
  drainNativeFallbacks(): void {
    this.setPresent(false)
    if (
      !this.deps.stores.inbox
        .listByState(['held', 'batched', 'delivered-direct'])
        .some((item) => item.remoteItemId !== null && item.pairedNativeFallback === 'pending')
    ) {
      this.stop()
      return
    }
    this.start()
    this.cancelDrain = this.timer(() => this.stop(), AVATAR_PRESENCE_TTL_MS + SUBSCRIBE_RETRY_MS)
  }

  /** Stops mirroring and renewing; ending the leases is the presence release's job. */
  stop(): void {
    this.present = false
    this.running = false
    this.stopTargetWatch?.()
    this.stopTargetWatch = null
    this.cancelDrain?.()
    this.cancelDrain = null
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
      for (const mirror of this.mirrors.values()) {
        mirror.leaseAcceptedUntil = 0
      }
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
        tracksWork: false,
        supportsLiaisonRules: false,
        renewPending: false,
        renewFlight: null,
        cursor: null,
        subscription: null,
        starting: false,
        generation: 0,
        leaseAcceptedUntil: 0,
        cancelRetry: null
      }
      this.mirrors.set(identity.id, mirror)
    }
    if (this.deps.environments.availability(identity) !== 'available') {
      return
    }
    if (mirror.supported !== true) {
      const capabilities = await this.capabilities(identity)
      mirror.supported = capabilities.includes(AVATAR_INBOX_CAPABILITY)
      mirror.tracksWork = capabilities.includes(AVATAR_INBOX_TRACKED_WORK_CAPABILITY)
      mirror.supportsLiaisonRules =
        this.deps.liveRules !== undefined &&
        capabilities.includes(AVATAR_INBOX_LIAISON_RULES_CAPABILITY)
      if (!mirror.supported) {
        return
      }
    }
    await this.renew(mirror)
    void this.ensureSubscription(mirror)
  }

  private async capabilities(identity: FleetEnvironmentIdentity): Promise<readonly string[]> {
    try {
      const response = await this.deps.environments.status(identity)
      return response.ok ? (response.result.capabilities ?? []) : []
    } catch {
      return []
    }
  }

  private renew(mirror: MirrorState): Promise<void> {
    if (!this.present || this.mirrors.get(mirror.identity.id) !== mirror) {
      return Promise.resolve()
    }
    mirror.renewPending = true
    mirror.renewFlight ??= this.flushRenewal(mirror).finally(() => {
      mirror.renewFlight = null
      if (mirror.renewPending) {
        void this.renew(mirror)
      }
    })
    return mirror.renewFlight
  }

  private async flushRenewal(mirror: MirrorState): Promise<void> {
    while (this.present && mirror.renewPending && this.mirrors.get(mirror.identity.id) === mirror) {
      mirror.renewPending = false
      await this.sendPresence(mirror)
    }
  }

  private async sendPresence(mirror: MirrorState): Promise<void> {
    try {
      const requestedAt = this.now()
      const response = await this.deps.environments.read(mirror.identity, 'avatarInbox.presence', {
        avatarHostId: this.deps.avatarHostId(),
        ttlMs: AVATAR_PRESENCE_TTL_MS,
        ...(mirror.tracksWork
          ? { trackedWork: this.deps.stores.targets.trackedWork(mirror.hostId) }
          : {})
      })
      mirror.leaseAcceptedUntil =
        this.present && response.ok ? requestedAt + AVATAR_PRESENCE_TTL_MS : 0
      if (!response.ok) {
        if (response.error.code === 'method_not_found') {
          mirror.supported = false
        } else if (mirror.tracksWork && response.error.code === 'invalid_argument') {
          mirror.tracksWork = false
          mirror.renewPending = true
        }
      }
    } catch (error) {
      mirror.leaseAcceptedUntil = 0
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
        {
          ...(mirror.cursor === null ? {} : { after: mirror.cursor }),
          ...(mirror.supportsLiaisonRules ? { liaisonRules: true } : {})
        },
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
      } else if (mirror.supportsLiaisonRules && response.error.code === 'invalid_argument') {
        mirror.supportsLiaisonRules = false
        this.closeSubscription(mirror)
        this.scheduleRetry(mirror)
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
      case 'liaison-rules':
        if (mirror.supportsLiaisonRules && this.present) {
          void this.answerLiaisonRules(mirror, event.data)
        }
        return
      case 'gap':
        // its full snapshot follows on this stream and is reconciled by remoteItemId
        mirror.cursor = null
    }
  }

  private async answerLiaisonRules(
    mirror: MirrorState,
    request: AvatarLiaisonRulesRequest
  ): Promise<void> {
    try {
      const reply = await this.deps.environments.read(mirror.identity, 'workstream.get', {
        id: request.workstreamId
      })
      const verified = reply.ok ? activeWorkstreamSchema.safeParse(reply.result) : null
      if (!this.present || this.mirrors.get(mirror.identity.id) !== mirror) {
        return
      }
      const eligible = verified?.success && verified.data.workstream.id === request.workstreamId
      const rules = eligible
        ? (this.deps.liveRules?.() ?? []).filter(
            (rule) =>
              (request.precedentId === undefined || rule.id === request.precedentId) &&
              guidesPairedLiaison(rule)
          )
        : []
      await this.deps.environments.read(mirror.identity, 'avatarInbox.answerLiaisonRules', {
        requestId: request.requestId,
        rules
      })
    } catch {
      // The owner times out without granting permission.
    }
  }

  /** Records the host's item under one local copy, adopting the host's terminal states. */
  private apply(mirror: MirrorState, remote: InboxItem): void {
    const { inbox } = this.deps.stores
    const { pairingRevision } = mirror.identity
    const existing = inbox.findRemote(mirror.hostId, remote.id)
    const ownNativeHold =
      mirror.leaseAcceptedUntil > this.now() &&
      remote.state === 'held' &&
      remote.directNotice?.channel === 'native' &&
      remote.directNotice.request !== null &&
      !remote.informational
    if (existing === null) {
      const now = this.now()
      const saved = inbox.save({
        ...remote,
        id: createTimeOrderedId('itm_', now),
        hostId: mirror.hostId,
        remoteItemId: remote.id,
        mirroredPairingRevision: pairingRevision,
        pairedNativeFallback: ownNativeHold ? 'pending' : undefined,
        pairedNativeFallbackRevision: ownNativeHold ? pairingRevision : undefined,
        batchId: null,
        createdAt: remote.createdAt,
        updatedAt: now
      })
      this.announce(saved)
      return
    }
    if (
      existing.batchId !== null &&
      (remote.state === 'resolved' || remote.state === 'settled') &&
      (existing.mirroredPairingRevision ?? existing.pairedNativeFallbackRevision) !==
        pairingRevision
    ) {
      return
    }
    const pendingFallback =
      existing.pairedNativeFallback === 'pending' &&
      existing.pairedNativeFallbackRevision === pairingRevision
    const releasedNative = remote.state === 'delivered-direct' && pendingFallback
    const from: readonly InboxItemState[] | undefined =
      releasedNative && (existing.state === 'batched' || existing.state === 'delivered-direct')
        ? [existing.state]
        : ADOPTED_FROM[remote.state]
    if (from !== undefined && from.includes(existing.state)) {
      const [changed] = inbox.transition([existing.id], from, (current) => ({
        ...current,
        state: remote.state,
        ...(remote.state === 'delivered-direct' ? { batchId: null } : {}),
        ...(remote.state === 'delivered-direct' && existing.pairedNativeFallback === 'pending'
          ? {
              pairedNativeFallback: releasedNative
                ? remote.updatedAt >= remote.deadlineAt
                  ? 'deadline'
                  : 'lease-end'
                : undefined,
              pairedNativeFallbackRevision: releasedNative ? pairingRevision : undefined
            }
          : {})
      }))
      if (changed) {
        this.announce(changed)
        if (releasedNative) {
          this.deps.onNativeFallback?.(changed)
        }
      }
      return
    }
    if (existing.state === 'held') {
      if (ownNativeHold && !pendingFallback) {
        inbox.transition([existing.id], ['held'], (item) => ({
          ...item,
          pairedNativeFallback: 'pending',
          pairedNativeFallbackRevision: pairingRevision,
          directNotice: remote.directNotice,
          deadlineAt: remote.deadlineAt
        }))
      }
      this.announce(existing)
    }
  }

  private announce(item: InboxItem): void {
    if (item.state === 'held') {
      if (this.cancelDrain === null) {
        this.deps.onHeld(item)
      }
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
