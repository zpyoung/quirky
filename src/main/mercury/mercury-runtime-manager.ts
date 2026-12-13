// Supervises Mercury owners on this host: at most one per profile, started only when something
// acquires it, drained before upgrades, removal and quit, and reclaimed once idle with no holds.
// Owner credentials stay here: callers get leases that mint one-use tickets, never the host key.

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  mercuryIncompatibilityText,
  type MercuryIncompatibility
} from '../../shared/mercury-runtime'
import {
  drainStrayOwner,
  MercuryOwnerProcess,
  type MercuryOwnerExit,
  type MercuryOwnerIdentity,
  type MercuryOwnerLaunch,
  type MercurySessionTicket
} from './mercury-owner-process'
import {
  backupMercuryStore,
  mercuryProfileKey,
  mercuryProfilePaths,
  planMercuryActivation,
  prepareMercuryProfile,
  readMercuryStoreState,
  restoreMercuryStore,
  writeMercuryStoreState,
  type MercuryProfilePaths,
  type MercuryProfileRef
} from './mercury-profile-store'
import {
  MercuryManifestSchema,
  mercuryIncompatibility,
  type MercuryHost,
  type MercuryManifest
} from './mercury-runtime-release'

export type MercuryUnavailableReason =
  | MercuryIncompatibility
  | 'not-installed'
  | 'store-incompatible'
  | 'start-failed'
  | 'crash-loop'
  | 'stopping'

export class MercuryRuntimeUnavailableError extends Error {
  constructor(
    readonly reason: MercuryUnavailableReason,
    message: string
  ) {
    super(message)
  }
}

export type MercuryRetirementReason =
  | 'crashed'
  | 'idle'
  | 'upgrade'
  | 'removed'
  | 'quit'
  | 'activation-failed'

export type MercuryRetirement = { reason: MercuryRetirementReason }

/** A caller's claim on one running owner. Retired leases refuse tickets; every release is idempotent. */
export type MercuryOwnerLease = {
  readonly profileId: string
  readonly instanceId: string
  readonly authorityEpoch: number
  readonly runtimeVersion: string
  readonly websocketUrl: string
  readonly retired: boolean
  /** A fresh one-use native ticket with private profile authority (30 s), redeemed in main only. */
  mintPrivateTicket(): Promise<MercurySessionTicket>
  /** Keeps the owner from idle reclaim while unsettled work, approvals or unknown outcomes exist. */
  hold(reason: string): () => void
  /** Called once when the owner behind this lease stops serving it. */
  onRetired(listener: (retirement: MercuryRetirement) => void): () => void
  release(): void
}

export type MercuryOwnerHandle = {
  readonly identity: MercuryOwnerIdentity
  readonly exited: Promise<MercuryOwnerExit>
  readonly running: boolean
  mintSessionTicket(): Promise<MercurySessionTicket>
  drain(graceMs: number): Promise<'drained' | 'terminated'>
  terminate(): Promise<void>
}

export type MercuryInstalledRelease = { folder: string; version: string; current: boolean }

export type MercuryRuntimeManagerDeps = {
  /** This host's folder for Mercury profiles and the manifests of releases it activated. */
  mercuryRoot: string
  host: MercuryHost
  /** The signed manifest this build pins, or null without one. */
  pinnedManifest: () => MercuryManifest | null
  /** The release folder launches resolve to, as Quirky's installation reads it. */
  installedRelease: () => MercuryInstalledRelease | null
  releaseFolder: (version: string) => string
  /** Proves a release folder matches its manifest and signature before its binary runs. */
  verifyLaunch: (folder: string, manifest: MercuryManifest, signal: AbortSignal) => Promise<void>
  startOwner?: (launch: MercuryOwnerLaunch) => Promise<MercuryOwnerHandle>
  /** Settles an owner of the profile that this run did not start; answers whether one ran. */
  drainStray?: (dataDir: string, graceMs: number) => Promise<boolean>
  idleMs?: number
  drainGraceMs?: number
  startupTimeoutMs?: number
  startAttempts?: number
  crashLoopLimit?: number
  crashLoopWindowMs?: number
  now?: () => number
}

type RunningOwner = {
  handle: MercuryOwnerHandle
  version: string
  folder: string
  leases: Set<Lease>
  holds: Map<string, string>
  expectedExit: boolean
  idleTimer: ReturnType<typeof setTimeout> | null
}

type Entry = {
  key: string
  paths: MercuryProfilePaths
  starting: Promise<RunningOwner> | null
  running: RunningOwner | null
  stopping: Promise<void> | null
  failures: number[]
}

type LaunchRelease = { folder: string; version: string; manifest: MercuryManifest }

const DEFAULTS = {
  idleMs: 10 * 60_000,
  drainGraceMs: 15_000,
  startupTimeoutMs: 15_000,
  startAttempts: 2,
  crashLoopLimit: 3,
  crashLoopWindowMs: 5 * 60_000
}
const QUIT_DRAIN_GRACE_MS = 12_000

class Lease implements MercuryOwnerLease {
  retired = false
  private released = false
  private readonly listeners = new Set<(retirement: MercuryRetirement) => void>()
  private readonly holdIds = new Set<string>()

  constructor(
    private readonly owner: RunningOwner,
    private readonly onHoldsChanged: () => void
  ) {}

  get profileId(): string {
    return this.owner.handle.identity.profileId
  }
  get instanceId(): string {
    return this.owner.handle.identity.instanceId
  }
  get authorityEpoch(): number {
    return this.owner.handle.identity.authorityEpoch
  }
  get runtimeVersion(): string {
    return this.owner.version
  }
  get websocketUrl(): string {
    return this.owner.handle.identity.websocketUrl
  }

  async mintPrivateTicket(): Promise<MercurySessionTicket> {
    if (this.retired || this.released) {
      throw new MercuryRuntimeUnavailableError(
        'stopping',
        'This Mercury owner no longer serves the lease.'
      )
    }
    const ticket = await this.owner.handle.mintSessionTicket()
    // a retirement during the mint fences the ticket too
    if (this.retired || ticket.instanceId !== this.instanceId) {
      throw new MercuryRuntimeUnavailableError(
        'stopping',
        'This Mercury owner no longer serves the lease.'
      )
    }
    return ticket
  }

  hold(reason: string): () => void {
    if (this.retired || this.released) {
      return () => {}
    }
    const id = randomUUID()
    this.holdIds.add(id)
    this.owner.holds.set(id, reason)
    this.onHoldsChanged()
    return () => {
      if (this.holdIds.delete(id)) {
        this.owner.holds.delete(id)
        this.onHoldsChanged()
      }
    }
  }

  onRetired(listener: (retirement: MercuryRetirement) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  release(): void {
    if (this.released) {
      return
    }
    this.released = true
    this.dropHolds()
    this.owner.leases.delete(this)
    this.onHoldsChanged()
  }

  retire(retirement: MercuryRetirement): void {
    if (this.retired) {
      return
    }
    this.retired = true
    this.dropHolds()
    this.owner.leases.delete(this)
    const listeners = [...this.listeners]
    this.listeners.clear()
    for (const listener of listeners) {
      try {
        listener(retirement)
      } catch (error) {
        console.warn('[mercury] a retirement listener failed:', error)
      }
    }
  }

  private dropHolds(): void {
    for (const id of this.holdIds) {
      this.owner.holds.delete(id)
    }
    this.holdIds.clear()
  }
}

export class MercuryRuntimeManager {
  private readonly entries = new Map<string, Entry>()
  private readonly options: typeof DEFAULTS
  private readonly verified = new Map<string, string>()
  private readonly failedVersions = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private blocked: string | null = null
  private fault: string | null = null

  constructor(private readonly deps: MercuryRuntimeManagerDeps) {
    this.options = {
      idleMs: deps.idleMs ?? DEFAULTS.idleMs,
      drainGraceMs: deps.drainGraceMs ?? DEFAULTS.drainGraceMs,
      startupTimeoutMs: deps.startupTimeoutMs ?? DEFAULTS.startupTimeoutMs,
      startAttempts: deps.startAttempts ?? DEFAULTS.startAttempts,
      crashLoopLimit: deps.crashLoopLimit ?? DEFAULTS.crashLoopLimit,
      crashLoopWindowMs: deps.crashLoopWindowMs ?? DEFAULTS.crashLoopWindowMs
    }
  }

  /** Joins or lazily starts the one owner for `ref`; concurrent calls share a single start. */
  async acquire(ref: MercuryProfileRef): Promise<MercuryOwnerLease> {
    const key = mercuryProfileKey(ref)
    const entry: Entry = this.entries.get(key) ?? {
      key,
      paths: mercuryProfilePaths(this.deps.mercuryRoot, key),
      starting: null,
      running: null,
      stopping: null,
      failures: []
    }
    this.entries.set(key, entry)
    for (;;) {
      if (this.blocked) {
        throw new MercuryRuntimeUnavailableError('stopping', this.blocked)
      }
      if (entry.stopping) {
        await entry.stopping
        continue
      }
      const { running } = entry
      if (running?.handle.running && !running.expectedExit) {
        return this.lease(entry, running)
      }
      if (this.crashLooping(entry)) {
        throw new MercuryRuntimeUnavailableError(
          'crash-loop',
          'Mercury stopped unexpectedly several times. Repair it in Settings to try again.'
        )
      }
      const started = (entry.starting ??= this.launch(entry).finally(() => {
        entry.starting = null
      }))
      const owner = await started
      if (entry.running === owner && owner.handle.running) {
        return this.lease(entry, owner)
      }
    }
  }

  /** What Settings shows: a latched failure, if any, and how many owners run now. */
  describe(): { fault: string | null; runningOwners: number } {
    let runningOwners = 0
    for (const entry of this.entries.values()) {
      runningOwners += entry.running?.handle.running ? 1 : 0
    }
    return { fault: this.fault, runningOwners }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** A repair clears every latched failure so the next acquire tries again. */
  clearFaults(): void {
    this.failedVersions.clear()
    this.verified.clear()
    for (const entry of this.entries.values()) {
      entry.failures = []
    }
    this.setFault(null)
  }

  /** Called when the installed release changes: owners on another release drain now, and their
   *  callers reacquire onto the new one. */
  async activateInstalledRelease(): Promise<void> {
    const installed = this.deps.installedRelease()
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        const { running } = entry
        if (running && installed && running.folder !== installed.folder) {
          await this.drainEntry(entry, 'upgrade')
        }
      })
    )
  }

  /** Drains every owner, refuses new starts while `work` runs, then reopens. */
  async withOwnersStopped(
    reason: MercuryRetirementReason,
    work: () => Promise<void>
  ): Promise<void> {
    const message = 'Mercury is being changed on this host. Try again in a moment.'
    this.blocked = message
    try {
      await this.drainAll(reason, this.options.drainGraceMs)
      await work()
    } finally {
      this.blocked = this.blocked === message ? null : this.blocked
    }
  }

  /** Quit: drain every owner within the quit barrier and refuse any later start. */
  async shutdown(): Promise<void> {
    this.blocked = 'Quirky is quitting.'
    await this.drainAll('quit', Math.min(this.options.drainGraceMs, QUIT_DRAIN_GRACE_MS))
  }

  private async drainAll(reason: MercuryRetirementReason, graceMs: number): Promise<void> {
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        await entry.starting?.catch(() => {})
        await this.drainEntry(entry, reason, graceMs)
      })
    )
  }

  private lease(entry: Entry, owner: RunningOwner): Lease {
    const lease = new Lease(owner, () => this.scheduleIdle(entry, owner))
    owner.leases.add(lease)
    this.scheduleIdle(entry, owner)
    return lease
  }

  private async launch(entry: Entry): Promise<RunningOwner> {
    const release = await this.chooseRelease(entry)
    const activation = await planMercuryActivation(entry.paths.root, release.manifest)
    if (activation.kind === 'refuse') {
      this.setFault(
        `Mercury ${release.version} can't open this profile's data, which a newer release upgraded. Quirky kept the data unchanged.`
      )
      throw new MercuryRuntimeUnavailableError(
        'store-incompatible',
        "This Mercury release can't open data a newer release upgraded."
      )
    }
    if (activation.kind === 'restore') {
      await restoreMercuryStore(entry.paths, activation.backup, activation.schema, release.version)
    }
    const previous = await readMercuryStoreState(entry.paths.root)
    const backedUp =
      activation.kind === 'upgrade' && previous
        ? await backupMercuryStore(entry.paths, previous)
        : null
    await prepareMercuryProfile(entry.paths)
    // recorded before the start: a release may migrate the store before it reports ready
    await this.recordStore(entry, release)
    try {
      return await this.startVerified(entry, release)
    } catch (error) {
      if (!(error instanceof MercuryRuntimeUnavailableError) || error.reason !== 'start-failed') {
        throw error
      }
      // a release that can't become ready is rolled back, with the store it may have migrated
      this.failedVersions.add(release.version)
      if (backedUp && previous) {
        await restoreMercuryStore(
          entry.paths,
          backedUp,
          previous.storeSchema,
          previous.runtimeVersion
        )
      } else if (previous) {
        await writeMercuryStoreState(entry.paths.root, previous)
      }
      const fallback = await this.chooseRelease(entry).catch(() => null)
      if (!fallback) {
        this.setFault(
          `Mercury ${release.version} didn't start on this host. Repair it to try again.`
        )
        throw error
      }
      this.setFault(
        `Mercury ${release.version} didn't start on this host, so Quirky went back to ${fallback.version}.`
      )
      console.warn(
        `[mercury] ${release.version} failed activation; rolling back to ${fallback.version}`
      )
      await this.recordStore(entry, fallback)
      return await this.startVerified(entry, fallback)
    }
  }

  private async startVerified(entry: Entry, release: LaunchRelease): Promise<RunningOwner> {
    await this.verifyRelease(release).catch((error: unknown) => {
      console.warn(`[mercury] ${release.version} failed launch verification:`, describe(error))
      throw new MercuryRuntimeUnavailableError(
        'start-failed',
        `Mercury ${release.version} no longer matches its signed release. Repair it in Settings.`
      )
    })
    let lastError: unknown = null
    for (let attempt = 0; attempt < this.options.startAttempts; attempt += 1) {
      if (this.blocked) {
        throw new MercuryRuntimeUnavailableError('stopping', this.blocked)
      }
      try {
        if (
          await (this.deps.drainStray ?? drainStrayOwner)(
            entry.paths.dataDir,
            this.options.drainGraceMs
          )
        ) {
          console.warn(
            '[mercury] settled an owner this run did not start before taking its profile'
          )
        }
        const handle = await (this.deps.startOwner ?? MercuryOwnerProcess.start)({
          binary: join(release.folder, release.manifest.binary.path),
          dataDir: entry.paths.dataDir,
          homeDir: entry.paths.homeDir,
          tmpDir: entry.paths.tmpDir,
          startupTimeoutMs: this.options.startupTimeoutMs
        })
        return await this.adopt(entry, release, handle)
      } catch (error) {
        lastError = error
        this.recordFailure(entry)
        console.warn(`[mercury] owner start ${attempt + 1} failed:`, describe(error))
        if (this.crashLooping(entry)) {
          break
        }
      }
    }
    throw new MercuryRuntimeUnavailableError(
      'start-failed',
      `Mercury ${release.version} did not become ready. ${describe(lastError)}`.trim()
    )
  }

  private async adopt(
    entry: Entry,
    release: LaunchRelease,
    handle: MercuryOwnerHandle
  ): Promise<RunningOwner> {
    if (this.blocked) {
      await handle.terminate()
      throw new MercuryRuntimeUnavailableError('stopping', this.blocked)
    }
    const owner: RunningOwner = {
      handle,
      version: release.version,
      folder: release.folder,
      leases: new Set(),
      holds: new Map(),
      expectedExit: false,
      idleTimer: null
    }
    entry.running = owner
    void handle.exited.then(() => this.onExit(entry, owner))
    await this.rememberManifest(release.manifest).catch((error: unknown) => {
      console.warn('[mercury] release manifest not kept for rollback:', describe(error))
    })
    this.notify()
    return owner
  }

  private async recordStore(entry: Entry, release: LaunchRelease): Promise<void> {
    const previous = await readMercuryStoreState(entry.paths.root)
    await writeMercuryStoreState(entry.paths.root, {
      storeSchema: Math.max(previous?.storeSchema ?? 0, release.manifest.profileSchema.max),
      runtimeVersion: release.version
    })
  }

  private onExit(entry: Entry, owner: RunningOwner): void {
    if (owner.idleTimer) {
      clearTimeout(owner.idleTimer)
    }
    if (!owner.expectedExit) {
      this.recordFailure(entry)
      console.warn(`[mercury] owner ${owner.handle.identity.instanceId} exited unexpectedly`)
    }
    this.retireAll(owner, owner.expectedExit ? 'removed' : 'crashed')
    if (entry.running === owner) {
      entry.running = null
    }
    this.notify()
  }

  private async drainEntry(
    entry: Entry,
    reason: MercuryRetirementReason,
    graceMs = this.options.drainGraceMs
  ): Promise<void> {
    if (entry.stopping) {
      return entry.stopping
    }
    const owner = entry.running
    if (!owner?.handle.running) {
      return
    }
    owner.expectedExit = true
    if (owner.idleTimer) {
      clearTimeout(owner.idleTimer)
    }
    this.retireAll(owner, reason)
    entry.stopping = owner.handle
      .drain(graceMs)
      .then((outcome) => {
        if (outcome === 'terminated') {
          console.warn(`[mercury] owner did not settle within ${graceMs} ms and was stopped`)
        }
      })
      .catch((error: unknown) => console.warn('[mercury] drain failed:', describe(error)))
      .finally(() => {
        entry.stopping = null
        if (entry.running === owner) {
          entry.running = null
        }
        this.notify()
      })
    return entry.stopping
  }

  private retireAll(owner: RunningOwner, reason: MercuryRetirementReason): void {
    for (const lease of [...owner.leases]) {
      lease.retire({ reason })
    }
    owner.holds.clear()
  }

  private scheduleIdle(entry: Entry, owner: RunningOwner): void {
    if (owner.idleTimer) {
      clearTimeout(owner.idleTimer)
      owner.idleTimer = null
    }
    if (owner.holds.size > 0 || owner.expectedExit) {
      return
    }
    owner.idleTimer = setTimeout(() => {
      owner.idleTimer = null
      if (owner.holds.size === 0 && entry.running === owner) {
        void this.drainEntry(entry, 'idle')
      }
    }, this.options.idleMs)
    owner.idleTimer.unref?.()
  }

  private async chooseRelease(entry: Entry): Promise<LaunchRelease> {
    const pinned = this.deps.pinnedManifest()
    const incompatibility = mercuryIncompatibility(
      pinned ? { tag: 'pinned', manifest: pinned } : null,
      this.deps.host
    )
    const installed = this.deps.installedRelease()
    const state = await readMercuryStoreState(entry.paths.root)
    const candidates: string[] = []
    if (installed && incompatibility === null) {
      candidates.push(installed.version)
    }
    // the release the store last ran is the rollback target, when Quirky still holds it
    if (state && !candidates.includes(state.runtimeVersion)) {
      candidates.push(state.runtimeVersion)
    }
    for (const version of candidates) {
      if (this.failedVersions.has(version)) {
        continue
      }
      const manifest = version === pinned?.version ? pinned : await this.storedManifest(version)
      if (
        manifest &&
        mercuryIncompatibility({ tag: 'stored', manifest }, this.deps.host) === null &&
        (await stat(this.deps.releaseFolder(version)).catch(() => null))?.isDirectory()
      ) {
        return { folder: this.deps.releaseFolder(version), version, manifest }
      }
    }
    if (incompatibility) {
      throw new MercuryRuntimeUnavailableError(
        incompatibility,
        mercuryIncompatibilityText(incompatibility)
      )
    }
    throw new MercuryRuntimeUnavailableError(
      installed ? 'start-failed' : 'not-installed',
      installed
        ? 'No verified Mercury release can start on this host. Repair it in Settings.'
        : 'Mercury is not installed on this host.'
    )
  }

  /** Full digest and signature proof once per release folder per run; later starts recheck its
   *  binary's identity on disk so a swapped file is proven again. */
  private async verifyRelease(release: LaunchRelease): Promise<void> {
    const binary = await stat(join(release.folder, release.manifest.binary.path))
    const fingerprint = `${release.version}:${binary.ino}:${binary.size}:${binary.mtimeMs}`
    if (this.verified.get(release.folder) === fingerprint) {
      return
    }
    await this.deps.verifyLaunch(release.folder, release.manifest, AbortSignal.timeout(60_000))
    this.verified.set(release.folder, fingerprint)
  }

  private async rememberManifest(manifest: MercuryManifest): Promise<void> {
    const dir = join(this.deps.mercuryRoot, 'manifests')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const temporary = join(dir, `.${randomUUID()}`)
    await writeFile(temporary, JSON.stringify(manifest), { mode: 0o600 })
    await rename(temporary, join(dir, `${manifest.version}.json`))
  }

  private async storedManifest(version: string): Promise<MercuryManifest | null> {
    if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
      return null
    }
    const text = await readFile(
      join(this.deps.mercuryRoot, 'manifests', `${version}.json`),
      'utf8'
    ).catch(() => null)
    const parsed = text === null ? null : MercuryManifestSchema.safeParse(parseJson(text))
    return parsed?.success && parsed.data.version === version ? parsed.data : null
  }

  private recordFailure(entry: Entry): void {
    const now = (this.deps.now ?? Date.now)()
    entry.failures = [...entry.failures, now].filter(
      (at) => now - at < this.options.crashLoopWindowMs
    )
    if (this.crashLooping(entry)) {
      this.setFault('Mercury stopped unexpectedly several times, so Quirky stopped restarting it.')
    }
  }

  private crashLooping(entry: Entry): boolean {
    const now = (this.deps.now ?? Date.now)()
    return (
      entry.failures.filter((at) => now - at < this.options.crashLoopWindowMs).length >=
      this.options.crashLoopLimit
    )
  }

  private setFault(fault: string | null): void {
    if (this.fault !== fault) {
      this.fault = fault
      this.notify()
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : error === null ? '' : String(error)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
