// Quirky's sessions on one Mercury profile, over one private connection to its owner. The
// connection is the one every policy binding was made on, so it stays open while any chat needs
// one; when it or the owner goes away, the client reacquires, reconnects, rebinds and reconciles
// every chat, and holds the owner against idle reclaim while anything is unsettled.

import { emptyMercuryPolicyGrant, type MercuryPolicyGrant } from './mercury-execution-policy'
import {
  MercuryNativeConnection,
  MercuryProtocolError,
  type MercuryEvent
} from './mercury-native-connection'
import type { MercuryOwnerLease, MercuryRetirement } from './mercury-owner-lease'
import type { MercuryProfileRef } from './mercury-profile-store'
import type { MercuryChatBinder, MercuryChatHost, MercuryLive } from './mercury-chat-contract'
import { MercuryChat } from './mercury-session-chat'
import {
  hasUnsettledWork,
  type MercuryStoredAdmission,
  type MercurySessionStore
} from './mercury-session-store'
import type { MercuryOwnerSpendMode } from './mercury-native-connection'
import { stopAndConfirmChatTurns, type MercuryTurnStop } from './mercury-chat-turn-stop'

const RECONNECT_DELAYS_MS = [250, 1_000, 2_000, 5_000, 10_000, 30_000] as const
const HOLD_REASON = 'mercury sessions have unsettled work'

export type MercurySessionClientDeps = {
  ref: MercuryProfileRef
  acquire: (ref: MercuryProfileRef) => Promise<MercuryOwnerLease>
  store: MercurySessionStore
  grant?: MercuryPolicyGrant
  /** Plans each chat's bind, such as Quirky's tool grant; absent, every chat binds `grant`. */
  binder?: MercuryChatBinder
  /** Ends a chat's tool-bridge bindings before its policy is revoked on the owner. */
  revokeTools?: (chatKey: string) => Promise<void>
  /** Whether a chat may still run again; absent, every recorded chat counts as in use. */
  chatInUse?: (chatKey: string) => boolean
  connect?: (lease: MercuryOwnerLease) => Promise<MercuryNativeConnection>
  reconnectDelaysMs?: readonly number[]
  now?: () => number
  /** What each qualified owner showed it can meter, so unattended readiness reads the live owner. */
  onSpendMode?: (ref: MercuryProfileRef, mode: MercuryOwnerSpendMode) => void
}

export type MercuryChatOpen = { title: string; cwd: string | null }

export class MercurySessionClient {
  private live: MercuryLive | null = null
  private lease: MercuryOwnerLease | null = null
  private connecting: Promise<MercuryLive> | null = null
  private token = 0
  private readonly chats = new Map<string, MercuryChat>()
  private releaseHold: (() => void) | null = null
  private closed = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private attempts = 0
  private lastOwner: { instanceId: string; authorityEpoch: number } | null = null
  readonly grant: MercuryPolicyGrant
  private readonly host: MercuryChatHost

  constructor(private readonly deps: MercurySessionClientDeps) {
    this.grant = deps.grant ?? emptyMercuryPolicyGrant(deps.ref.role)
    this.host = {
      live: () => this.ensureLive(),
      current: () => this.live,
      store: deps.store,
      grant: this.grant,
      ...(deps.binder === undefined
        ? {}
        : {
            planBind: (input: Parameters<NonNullable<MercuryChatHost['planBind']>>[0]) =>
              deps.binder?.({ ...input, ref: deps.ref }) ?? Promise.resolve(null)
          }),
      ...(deps.revokeTools === undefined ? {} : { revokeTools: deps.revokeTools }),
      onSettlementChanged: () => this.syncHold(),
      now: () => (this.deps.now ?? Date.now)()
    }
  }

  /** The pid of the owner this client is attached to now, null while it has none. */
  get ownerPid(): number | null {
    return this.lease && !this.lease.retired ? (this.lease.ownerPid ?? null) : null
  }

  /** The chat for `chatKey`, created on the owner the first time and attached before it returns. */
  async chat(chatKey: string, open: MercuryChatOpen): Promise<MercuryChat> {
    if (this.closed) {
      throw new Error('Mercury sessions are shutting down.')
    }
    let chat = this.chats.get(chatKey)
    if (!chat) {
      const record = await this.deps.store.ensureSession(chatKey, open, (key) => this.release(key))
      chat = this.chats.get(chatKey) ?? new MercuryChat(chatKey, record, this.host)
      this.chats.set(chatKey, chat)
    }
    await chat.attach()
    return chat
  }

  /** Stops one open chat's queued and running turns; `idle` when this client hasn't opened it. */
  async stopTurns(chatKey: string, waitMs: number): Promise<MercuryTurnStop> {
    const chat = this.chats.get(chatKey)
    return chat === undefined ? 'idle' : stopAndConfirmChatTurns(chat, waitMs)
  }

  /** Takes one chat's bound grants back at once, when this client has that chat open. */
  async revokeGrants(chatKey: string, reason: string): Promise<void> {
    await this.chats.get(chatKey)?.revokeGrants(reason)
  }

  /**
   * Takes every open chat's bound grants back at once and binds what their grant sources give now;
   * one chat failing doesn't spare the others, and the call rejects once all have run.
   */
  async revokeAllGrants(reason: string): Promise<void> {
    const results = await Promise.allSettled(
      Array.from(this.chats.values(), (chat) => chat.revokeGrants(reason))
    )
    const failed = results.flatMap((result): unknown[] =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failed.length > 0) {
      throw new AggregateError(
        failed,
        `Mercury did not confirm revoking ${failed.length} chat policies.`
      )
    }
  }

  /** One chat's admissions as recorded, after reconciliation for a chat this client attached; it
   *  creates nothing on the owner. */
  async recordedAdmissions(chatKey: string): Promise<MercuryStoredAdmission[]> {
    const chat = this.chats.get(chatKey)
    if (chat) {
      return chat.admissions()
    }
    const record = (await this.deps.store.sessions()).find(([key]) => key === chatKey)?.[1]
    return structuredClone(record?.admissions ?? [])
  }

  /** Reattaches every chat Quirky recorded with unsettled work, so their outcomes reconcile
   *  without waiting for someone to open them. */
  async resumeRecorded(): Promise<void> {
    for (const [chatKey, record] of await this.deps.store.sessions()) {
      if (hasUnsettledWork(record) && record.sessionId && !this.chats.has(chatKey)) {
        this.chats.set(chatKey, new MercuryChat(chatKey, record, this.host))
      }
    }
    await Promise.all([...this.chats.values()].map((chat) => chat.attach()))
  }

  /** Hands the profile to a successor: every chat stops sending and saving for good, and the
   *  connection that held their bindings closes, so no work runs under this client's grant. */
  async fence(reason: string): Promise<void> {
    this.closed = true
    await this.connecting?.catch(() => null)
    await Promise.all(Array.from(this.chats.values(), (chat) => chat.fence(reason)))
    await this.shutdown()
  }

  /** Detaches every chat and lets the owner go; admitted work keeps running there. */
  async shutdown(): Promise<void> {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    await this.connecting?.catch(() => null)
    await Promise.all([...this.chats.values()].map((chat) => chat.flush().catch(() => {})))
    this.live?.connection.close('shutdown')
    this.live = null
    this.releaseHold?.()
    this.releaseHold = null
    this.lease?.release()
    this.lease = null
  }

  /** Lets go of a chat whose record the full store wants back, unless it may still be needed. */
  private release(chatKey: string): boolean {
    const chat = this.chats.get(chatKey)
    if (this.deps.chatInUse?.(chatKey) !== false || chat?.holdsOwner) {
      return false
    }
    chat?.end('session_released')
    this.chats.delete(chatKey)
    return true
  }

  private ensureLive(): Promise<MercuryLive> {
    if (this.closed) {
      return Promise.reject(new Error('Mercury sessions are shutting down.'))
    }
    if (this.live && !this.live.connection.closed && !this.live.lease.retired) {
      return Promise.resolve(this.live)
    }
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async connect(): Promise<MercuryLive> {
    if (!this.lease || this.lease.retired) {
      this.releaseHold = null
      this.lease = await this.deps.acquire(this.deps.ref)
    }
    const lease = this.lease
    let connection: MercuryNativeConnection
    try {
      connection = await (this.deps.connect ?? ((owner) => MercuryNativeConnection.open(owner)))(
        lease
      )
    } catch (error) {
      if (error instanceof MercuryProtocolError && error.failure !== 'closed') {
        // an owner Quirky can't qualify is never retried on its own
        for (const chat of this.chats.values()) {
          chat.markUnavailable(error.failure)
        }
        this.releaseHold?.()
        this.releaseHold = null
        lease.release()
        this.lease = null
      }
      throw error
    }
    if (this.closed || lease.retired) {
      connection.close('stale')
      throw new Error('The Mercury owner went away while Quirky connected.')
    }
    this.deps.onSpendMode?.(this.deps.ref, connection.spendMode)
    const token = (this.token += 1)
    const ownerChanged =
      this.lastOwner !== null &&
      (this.lastOwner.instanceId !== lease.instanceId ||
        this.lastOwner.authorityEpoch !== lease.authorityEpoch)
    this.lastOwner = { instanceId: lease.instanceId, authorityEpoch: lease.authorityEpoch }
    for (const chat of this.chats.values()) {
      chat.detach(ownerChanged)
    }
    const live: MercuryLive = { lease, connection, token }
    this.live = live
    this.attempts = 0
    connection.onEvent((event) => this.route(event, token))
    connection.onClose(() => this.connectionLost(token))
    lease.onRetired((retirement) => this.ownerRetired(token, retirement))
    this.syncHold()
    return live
  }

  private route(event: MercuryEvent, token: number): void {
    if (this.live?.token !== token || !event.sessionId) {
      return
    }
    for (const chat of this.chats.values()) {
      if (chat.sessionId === event.sessionId) {
        chat.receive(event)
      }
    }
  }

  private connectionLost(token: number): void {
    if (this.live?.token !== token) {
      return
    }
    this.live = null
    for (const chat of this.chats.values()) {
      chat.detach(false)
    }
    this.scheduleReconnect()
  }

  private ownerRetired(token: number, retirement: MercuryRetirement): void {
    if (this.live?.token === token) {
      this.live.connection.close('owner-retired')
      this.live = null
    }
    this.lease = null
    this.releaseHold = null
    for (const chat of this.chats.values()) {
      chat.detach(true)
      if (staysDown(retirement)) {
        chat.markUnavailable(retirement.reason)
      }
    }
    if (!staysDown(retirement)) {
      this.scheduleReconnect()
    }
  }

  /** Reconnects with backoff while some chat has work to reconcile; idle chats reconnect lazily. */
  private scheduleReconnect(): void {
    if (
      this.closed ||
      this.reconnectTimer ||
      ![...this.chats.values()].some((chat) => chat.holdsOwner)
    ) {
      return
    }
    const delays = this.deps.reconnectDelaysMs ?? RECONNECT_DELAYS_MS
    const delay = delays[this.attempts]
    if (delay === undefined) {
      for (const chat of this.chats.values()) {
        chat.markUnavailable('reconnect-failed')
      }
      this.attempts = 0
      return
    }
    this.attempts += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.resumeRecorded().catch((error: unknown) => {
        console.warn('[mercury] reconnect failed:', error instanceof Error ? error.message : error)
        this.scheduleReconnect()
      })
    }, delay)
    this.reconnectTimer.unref()
  }

  /** One hold on the owner while any chat has work it holds; none otherwise, so it can idle. */
  private syncHold(): void {
    const wanted = [...this.chats.values()].some((chat) => chat.holdsOwner)
    if (wanted && !this.releaseHold && this.lease && !this.lease.retired) {
      this.releaseHold = this.lease.hold(HOLD_REASON)
    } else if (!wanted && this.releaseHold) {
      this.releaseHold()
      this.releaseHold = null
    }
  }
}

/** Retirements an owner chose: the chats wait for that choice to change instead of reconnecting. */
function staysDown(retirement: MercuryRetirement): boolean {
  return (
    retirement.reason === 'quit' ||
    retirement.reason === 'removed' ||
    retirement.reason === 'revoked'
  )
}
