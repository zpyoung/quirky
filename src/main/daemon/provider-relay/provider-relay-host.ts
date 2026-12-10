import { randomUUID } from 'node:crypto'
import { lstat, mkdir, opendir, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { ProviderOwnershipJournal } from '../../provider-process/provider-ownership-journal'
import type { spawnRelayProviderProcess } from '../../provider-process/relay-provider-process'
import type {
  ProviderRelayAttachResult,
  ProviderRelayListResult,
  ProviderRelaySpawnResult,
  ProviderRelaySpawnSpec
} from '../daemon-provider-relay-protocol'
import { inspectProcessSignal } from '../daemon-process-inspection'
import { ProviderRelay } from './provider-relay'
import type { ProviderRelayStream } from './provider-relay-attachment'
import { waitAtMost } from './provider-relay-bounded-wait'

type PreparedRelayHost = {
  directory: string
  journal: ProviderOwnershipJournal
  spawn: typeof spawnRelayProviderProcess
}

type LaunchReceipt = {
  outcome: Promise<ProviderRelaySpawnResult>
  settled: boolean
  expiresAt: number
}

const MAX_CHAT_KEY_CHARS = 1024
const MAX_RELAYS = 64
const MAX_LAUNCH_RECEIPTS = 256
// Cover both 30s RPC attempts, including a retry whose first launch just ended.
const LAUNCH_RECEIPT_RETENTION_MS = 90_000
/** An ended relay nobody collects is dropped after this, so it never holds the daemon or its spool forever. */
const ENDED_RELAY_RETENTION_MS = 24 * 60 * 60 * 1000
/** Relay cleanup is disk work; shutdown waits for it only this long. */
const DISPOSE_WAIT_MS = 3000
const RELAY_SPOOL_NAME =
  /^r-([1-9]\d*)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.ndjson(?:\.line|\.compact)?$/

type RelayHostOptions = {
  /** `<daemon runtime dir>`; spools and the ownership journal live under its `chat-relay/`. */
  runtimeDir: string
  appVersion: string | null
  entryPath: string | null
  /** Echoed in spawn and list replies so a client knows which daemon start holds an agent. */
  daemonInstance?: string | null
  acceptsWork: () => boolean
  onLiveCountChanged: () => void
  log: (event: string, details?: Record<string, unknown>) => void
}

const launchString = (value: unknown): value is string =>
  typeof value === 'string' && !value.includes('\0')

function validSpec(spec: ProviderRelaySpawnSpec | undefined): spec is ProviderRelaySpawnSpec {
  return (
    !!spec &&
    launchString(spec.command) &&
    spec.command.length > 0 &&
    Array.isArray(spec.args) &&
    spec.args.every(launchString) &&
    launchString(spec.cwd) &&
    isAbsolute(spec.cwd) &&
    !!spec.env &&
    typeof spec.env === 'object' &&
    !Array.isArray(spec.env) &&
    Object.entries(spec.env).every(([key, value]) => launchString(key) && launchString(value)) &&
    (spec.exclusiveSessionId === undefined ||
      (launchString(spec.exclusiveSessionId) &&
        spec.exclusiveSessionId.length > 0 &&
        spec.exclusiveSessionId.length <= MAX_CHAT_KEY_CHARS)) &&
    (spec.appVersion === undefined || typeof spec.appVersion === 'string') &&
    (spec.entryPath === undefined || typeof spec.entryPath === 'string')
  )
}

async function privateRelayDirectory(directory: string): Promise<boolean> {
  const info = await lstat(directory)
  return info.isDirectory() && (info.mode & 0o077) === 0 && info.uid === process.getuid?.()
}

/** Agents this daemon owns for chats. Provider setup is deferred to the first launch. */
export class ProviderRelayHost {
  private readonly relays = new Map<string, ProviderRelay>()
  private readonly starting = new Set<string>()
  private readonly startingSessions = new Set<string>()
  private readonly launchReceipts = new Map<string, LaunchReceipt>()
  private readonly expiries = new Map<ProviderRelay, ReturnType<typeof setTimeout>>()
  private ready: Promise<PreparedRelayHost> | null = null
  private disposed = false
  private disposing: Promise<void> | null = null

  constructor(private readonly options: RelayHostOptions) {}

  get daemonInstance(): string | null {
    return this.options.daemonInstance ?? null
  }

  get supported(): boolean {
    return this.daemonInstance !== null
  }

  /** Includes launches that are in flight and ended agents whose output remains. */
  get liveCount(): number {
    return this.relays.size + this.starting.size
  }

  get runningCount(): number {
    let running = 0
    for (const relay of this.relays.values()) {
      running += relay.live ? 1 : 0
    }
    return running
  }

  async spawn(
    spec: ProviderRelaySpawnSpec | undefined,
    chatKey: unknown,
    clientStillConnected: () => boolean,
    retry = false
  ): Promise<ProviderRelaySpawnResult> {
    const previous = typeof chatKey === 'string' ? this.launchReceipts.get(chatKey) : undefined
    if (previous && previous.expiresAt > performance.now()) {
      return previous.outcome
    }
    // A replay that arrives after expiry can't safely start a new provider.
    if (retry) {
      return {
        spawnError: {
          code: 'RELAY_LAUNCH_UNKNOWN',
          message: 'Original relay launch is no longer known'
        }
      }
    }
    if (
      !this.supported ||
      this.disposed ||
      !this.options.acceptsWork() ||
      !clientStillConnected()
    ) {
      return { refused: 'unavailable' }
    }
    if (typeof chatKey !== 'string' || chatKey.length > MAX_CHAT_KEY_CHARS || !validSpec(spec)) {
      throw new Error('Invalid relay launch')
    }
    const sessionId = spec.exclusiveSessionId
    if (sessionId !== undefined && this.hasProviderForSession(sessionId)) {
      return {
        spawnError: { code: 'RELAY_CHAT_BUSY', message: 'Chat already has a running provider' }
      }
    }
    if (this.staleFor(spec)) {
      return { refused: 'stale-bundle' }
    }
    if (this.liveCount >= MAX_RELAYS || !this.hasReceiptCapacity()) {
      return { refused: 'unavailable' }
    }
    const relayId = `r-${process.pid}-${randomUUID()}`
    this.starting.add(chatKey)
    if (sessionId !== undefined) {
      this.startingSessions.add(sessionId)
    }
    const receipt: LaunchReceipt = {
      outcome: this.spawnReserved(spec, chatKey, relayId, clientStillConnected).finally(() => {
        receipt.settled = true
        if (sessionId !== undefined) {
          this.startingSessions.delete(sessionId)
        }
        if (this.starting.delete(chatKey)) {
          this.retainReceipt(receipt)
          this.options.onLiveCountChanged()
        }
      }),
      settled: false,
      expiresAt: Infinity
    }
    this.launchReceipts.set(chatKey, receipt)
    this.options.onLiveCountChanged()
    return receipt.outcome
  }

  private hasProviderForSession(sessionId: string): boolean {
    if (this.startingSessions.has(sessionId)) {
      return true
    }
    for (const relay of this.relays.values()) {
      if (relay.blocksNewProvider(sessionId)) {
        return true
      }
    }
    return false
  }

  private async spawnReserved(
    spec: ProviderRelaySpawnSpec,
    chatKey: string,
    relayId: string,
    clientStillConnected: () => boolean
  ): Promise<ProviderRelaySpawnResult> {
    const { directory, journal, spawn } = await this.prepare()
    if (this.disposed || !this.options.acceptsWork() || !clientStillConnected()) {
      return { refused: 'unavailable' }
    }
    const { managed, started, exitProof } = spawn(
      { command: spec.command, args: spec.args, cwd: spec.cwd, env: spec.env },
      journal
    )
    const relay = new ProviderRelay({
      relayId,
      chatKey,
      exclusiveSessionId: spec.exclusiveSessionId,
      managed,
      exitProof,
      spoolPath: join(directory, `${relayId}.ndjson`),
      keepAcpPrompt: spec.keepAcpPrompt === true,
      log: this.options.log,
      onSettled: () => {
        this.removeIfFinished(relay)
        this.expireWhenAbandoned(relay)
        this.options.onLiveCountChanged()
      },
      onDetached: () => this.expireWhenAbandoned(relay)
    })
    this.relays.set(relayId, relay)
    this.starting.delete(chatKey)
    this.options.onLiveCountChanged()
    const result = await started
    // Shutdown during the launch closes this agent; the caller must not be told it runs.
    if (
      this.disposed ||
      !this.options.acceptsWork() ||
      !clientStillConnected() ||
      !this.registered(relay)
    ) {
      if (this.registered(relay)) {
        await this.close(relayId, undefined)
      }
      return { spawnError: { code: 'RELAY_LAUNCH_ENDED', message: 'Relay stopped during startup' } }
    }
    if ('spawnError' in result) {
      await this.close(relayId, undefined)
      return result
    }
    const { pid } = result
    relay.markSpawned(pid)
    this.options.log('relay-spawned', { relayId, pid })
    return { relayId, pid }
  }

  /** A second attach takes the relay over; the earlier stream simply stops receiving it. */
  async attach(
    clientId: string,
    stream: ProviderRelayStream,
    relayId: unknown,
    fromSeq: unknown
  ): Promise<ProviderRelayAttachResult> {
    // An ended relay's expiry keeps running through attaches: it lives at most a day after it ends.
    const relay = this.requireRelay(relayId)
    try {
      const cursor = typeof fromSeq === 'number' && Number.isSafeInteger(fromSeq) ? fromSeq : 0
      return await relay.attach(clientId, stream, cursor)
    } finally {
      // An ended relay with nothing left to ack is done once a client has seen its outcome.
      this.removeIfFinished(relay)
    }
  }

  write(clientId: string, relayId: unknown, data: unknown): void {
    if (typeof data !== 'string') {
      throw new Error('Invalid relay write')
    }
    this.requireAttached(clientId, relayId).write(data)
  }

  ack(clientId: string, relayId: unknown, seq: unknown, keepFrom?: unknown): void {
    const relay = this.requireAttached(clientId, relayId)
    relay.ack(
      typeof seq === 'number' ? seq : 0,
      typeof keepFrom === 'number' ? keepFrom : undefined
    )
    this.removeIfFinished(relay)
  }

  /** A closed chat wants nothing more from its agent, so the ended relay goes with its spool. */
  async close(relayId: unknown, _grace: unknown): Promise<void> {
    const relay = this.requireRelay(relayId)
    // The root-only supervisor drains stdin before TERM, so the brief TERM grace does not apply.
    await relay.close()
    if (!relay.live) {
      this.remove(relay)
    }
  }

  async detach(clientId: string, relayId: unknown): Promise<void> {
    await this.requireRelay(relayId).detach(clientId)
  }

  list(): ProviderRelayListResult {
    return {
      relays: Array.from(this.relays.values(), (relay) => relay.info()),
      pendingChatKeys: Array.from(this.starting)
    }
  }

  private hasReceiptCapacity(): boolean {
    if (this.launchReceipts.size < MAX_LAUNCH_RECEIPTS) {
      return true
    }
    const now = performance.now()
    for (const [chatKey, receipt] of this.launchReceipts) {
      if (receipt.expiresAt <= now) {
        this.launchReceipts.delete(chatKey)
      }
    }
    // Never evict a receipt that a delayed retry can still need.
    return this.launchReceipts.size < MAX_LAUNCH_RECEIPTS
  }

  private retainReceipt(receipt: LaunchReceipt): void {
    receipt.expiresAt = performance.now() + LAUNCH_RECEIPT_RETENTION_MS
  }

  /** Every caller waits for the same cleanup, so a second shutdown path can't overtake the first. */
  dispose(): Promise<void> {
    this.disposing ??= this.disposeOnce()
    return this.disposing
  }

  private async disposeOnce(): Promise<void> {
    this.disposed = true
    for (const timer of this.expiries.values()) {
      clearTimeout(timer)
    }
    this.expiries.clear()
    const relays = [...this.relays.values()]
    this.relays.clear()
    await waitAtMost(Promise.all(relays.map((relay) => relay.dispose())), DISPOSE_WAIT_MS)
  }

  private staleFor(spec: ProviderRelaySpawnSpec): boolean {
    const { appVersion, entryPath } = this.options
    return (
      (appVersion ?? undefined) !== spec.appVersion ||
      (entryPath !== null && entryPath !== spec.entryPath)
    )
  }

  private requireRelay(relayId: unknown): ProviderRelay {
    const relay = typeof relayId === 'string' ? this.relays.get(relayId) : undefined
    if (!relay) {
      throw new Error('Relay not found')
    }
    return relay
  }

  private requireAttached(clientId: string, relayId: unknown): ProviderRelay {
    const relay = this.requireRelay(relayId)
    if (relay.attachedClientId !== clientId) {
      throw new Error('Relay not attached to this client')
    }
    return relay
  }

  private registered(relay: ProviderRelay): boolean {
    return this.relays.get(relay.relayId) === relay
  }

  private removeIfFinished(relay: ProviderRelay): void {
    if (relay.finished) {
      this.remove(relay)
    }
  }

  private remove(relay: ProviderRelay): void {
    this.clearExpiry(relay)
    if (this.registered(relay)) {
      this.relays.delete(relay.relayId)
      const receipt = this.launchReceipts.get(relay.chatKey)
      if (receipt?.settled) {
        this.retainReceipt(receipt)
      } else {
        // A close can remove the relay before its launch outcome settles.
        this.starting.add(relay.chatKey)
      }
      void relay.dispose()
      this.options.onLiveCountChanged()
    }
  }

  private expireWhenAbandoned(relay: ProviderRelay): void {
    // A late stdout end on an already removed relay must not pin it with a timer.
    // Attached or not: a client that stops acking can't keep an ended agent's output forever.
    if (!this.registered(relay) || relay.live || this.expiries.has(relay)) {
      return
    }
    const timer = setTimeout(() => {
      this.expiries.delete(relay)
      if (!relay.live) {
        this.remove(relay)
      }
    }, ENDED_RELAY_RETENTION_MS)
    timer.unref?.()
    this.expiries.set(relay, timer)
  }

  private clearExpiry(relay: ProviderRelay): void {
    const timer = this.expiries.get(relay)
    if (timer) {
      clearTimeout(timer)
      this.expiries.delete(relay)
    }
  }

  private prepare(): Promise<PreparedRelayHost> {
    this.ready ??= this.prepareOnce().catch((error: unknown) => {
      this.ready = null
      throw error
    })
    return this.ready
  }

  /** Spawn code loads on the first chat only, so a daemon that never relays starts as fast as before. */
  private async prepareOnce(): Promise<PreparedRelayHost> {
    const directory = join(this.options.runtimeDir, 'chat-relay')
    const journal = join(directory, 'provider-processes')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await privateRelayDirectory(directory))) {
      throw new Error('Relay directory is not private')
    }
    const [{ spawnRelayProviderProcess }, { ProviderOwnershipJournal }] = await Promise.all([
      import('../../provider-process/relay-provider-process'),
      import('../../provider-process/provider-ownership-journal')
    ])
    const ownership = await ProviderOwnershipJournal.open(journal)
    return { directory, journal: ownership, spawn: spawnRelayProviderProcess }
  }

  async sweepDeadOwnerSpools(): Promise<void> {
    const directory = join(this.options.runtimeDir, 'chat-relay')
    try {
      if (!(await privateRelayDirectory(directory))) {
        return
      }
      const entries = await opendir(directory)
      const protectedOwners = new Set<number>()
      for await (const entry of entries) {
        if (!entry.isFile()) {
          continue
        }
        const pid = Number(RELAY_SPOOL_NAME.exec(entry.name)?.[1])
        if (!(pid <= 0x7fffffff) || pid === process.pid || protectedOwners.has(pid)) {
          continue
        }
        // Cache only owners we won't touch; a reused PID can create new spools during this sweep.
        if (inspectProcessSignal(pid) === 'missing') {
          await unlink(join(directory, entry.name)).catch(() => {})
        } else {
          protectedOwners.add(pid)
        }
      }
    } catch {
      // Missing or inaccessible directories are normal; the sweep must not delay startup.
    }
  }
}
