// Supervises Mercury owners on this host: at most one per profile, started only when something
// acquires it, drained before upgrades, removal and quit, and reclaimed once idle with no holds.
// Owner credentials stay here: callers get leases that mint one-use tickets, never the host key.

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileTransactionLock } from '../file-transaction-lock'
import {
  Lease,
  MercuryRuntimeUnavailableError,
  profileInUse,
  type MercuryOwnerHandle,
  type MercuryOwnerLease,
  type MercuryRetirementReason,
  type RunningOwner
} from './mercury-owner-lease'
import {
  MercuryOwnerProcess,
  probeProfileOwner,
  type MercuryOwnerLaunch,
  type MercuryOwnerProvider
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
  chooseMercuryRelease,
  rememberMercuryManifest,
  type MercuryLaunchRelease,
  type MercuryReleaseSource
} from './mercury-release-choice'
import type { MercuryManifest } from './mercury-runtime-release'
import { MERCURY_NATIVE_PROVIDERS } from '../../shared/mercury-connections'

export {
  MercuryRuntimeUnavailableError,
  type MercuryOwnerHandle,
  type MercuryOwnerLease,
  type MercuryRetirement,
  type MercuryRetirementReason,
  type MercuryUnavailableReason
} from './mercury-owner-lease'
export type { MercuryInstalledRelease } from './mercury-release-choice'

export type MercuryRuntimeManagerDeps = MercuryReleaseSource & {
  /** Proves a release folder matches its manifest and signature before its binary runs. */
  verifyLaunch: (folder: string, manifest: MercuryManifest, signal: AbortSignal) => Promise<void>
  startOwner?: (launch: MercuryOwnerLaunch) => Promise<MercuryOwnerHandle>
  /** The relay route one owner launch calls its model through; revoked once that owner exits. */
  providerRoute?: (ref: MercuryProfileRef) => Promise<MercuryOwnerRoute>
  /** Runs inside the activation lock before a start; throwing refuses the start untouched. */
  prepareProfile?: (ref: MercuryProfileRef, paths: MercuryProfilePaths) => Promise<void>
  /** Whether any process may own the profile already; an unknown answer counts as in use. */
  probeOwner?: (dataDir: string) => Promise<'none' | 'in-use'>
  idleMs?: number
  drainGraceMs?: number
  startupTimeoutMs?: number
  startAttempts?: number
  crashLoopLimit?: number
  crashLoopWindowMs?: number
  now?: () => number
}

export type MercuryOwnerRoute = MercuryOwnerProvider & { revoke: () => void; native?: boolean }

type Entry = {
  key: string
  ref: MercuryProfileRef
  paths: MercuryProfilePaths
  starting: Promise<RunningOwner> | null
  running: RunningOwner | null
  stopping: Promise<void> | null
  failures: number[]
}

type LaunchRelease = MercuryLaunchRelease

const DEFAULTS = {
  idleMs: 10 * 60_000,
  drainGraceMs: 15_000,
  startupTimeoutMs: 15_000,
  startAttempts: 2,
  crashLoopLimit: 3,
  crashLoopWindowMs: 5 * 60_000
}
const QUIT_DRAIN_GRACE_MS = 12_000
const ACTIVATION_LOCK = 'activation'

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
      ref,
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
      if (this.anyOwnerAlive()) {
        throw new Error(
          'Mercury did not confirm it stopped, so its files were left in place. Try again.'
        )
      }
      await work()
    } finally {
      this.blocked = this.blocked === message ? null : this.blocked
    }
  }

  /** Stops one profile's owner for a pause, reset or credential change. Its admitted work settles
   *  on the owner, its route is revoked, and its callers don't reconnect on their own. */
  async retire(ref: MercuryProfileRef, reason: MercuryRetirementReason = 'revoked'): Promise<void> {
    const entry = this.entries.get(mercuryProfileKey(ref))
    if (!entry) {
      return
    }
    await entry.starting?.catch(() => {})
    entry.running?.revokeProvider?.()
    await this.drainEntry(entry, reason)
  }

  /** Quit: drain every owner within the quit barrier and refuse any later start. */
  async shutdown(): Promise<void> {
    this.blocked = 'Quirky is quitting.'
    await this.drainAll('quit', Math.min(this.options.drainGraceMs, QUIT_DRAIN_GRACE_MS))
  }

  private anyOwnerAlive(): boolean {
    return [...this.entries.values()].some((entry) => entry.running?.handle.running === true)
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

  /** One activation per profile across every Quirky process on this host; a held lock is
   *  another process activating it, which this run leaves alone. */
  private async launch(entry: Entry): Promise<RunningOwner> {
    try {
      return await withFileTransactionLock(
        join(entry.paths.root, ACTIVATION_LOCK),
        () => this.activate(entry),
        { retries: 0 }
      )
    } catch (error) {
      if (isLockHeld(error)) {
        throw profileInUse()
      }
      throw error
    }
  }

  private async activate(entry: Entry): Promise<RunningOwner> {
    // checked inside the lock and before any change to the store
    await this.requireProfileFree(entry)
    const release = await this.chooseRelease(entry)
    const activation = await planMercuryActivation(entry.paths, release.manifest)
    if (activation.kind === 'refuse') {
      this.setFault(
        activation.storeSchema === null
          ? "This profile holds Mercury data Quirky has no record of, so Quirky won't open it. Quirky kept the data unchanged."
          : `Mercury ${release.version} can't open this profile's data, which a newer release upgraded. Quirky kept the data unchanged.`
      )
      throw new MercuryRuntimeUnavailableError(
        'store-incompatible',
        "This Mercury release can't safely open this profile's data."
      )
    }
    const previous = await readMercuryStoreState(entry.paths.root)
    const backedUp =
      activation.kind === 'upgrade' && previous
        ? await backupMercuryStore(entry.paths, previous)
        : null
    await prepareMercuryProfile(entry.paths)
    await this.deps.prepareProfile?.(entry.ref, entry.paths)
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
        await restoreMercuryStore(entry.paths, backedUp, previous)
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
      await this.requireProfileFree(entry)
      const route = (await this.deps.providerRoute?.(entry.ref)) ?? null
      try {
        if (route?.native && !release.manifest.features?.includes(MERCURY_NATIVE_PROVIDERS)) {
          throw new Error('This Mercury release cannot use the selected provider.')
        }
        const handle = await (this.deps.startOwner ?? MercuryOwnerProcess.start)({
          binary: join(release.folder, release.manifest.binary.path),
          dataDir: entry.paths.dataDir,
          homeDir: entry.paths.homeDir,
          tmpDir: entry.paths.tmpDir,
          startupTimeoutMs: this.options.startupTimeoutMs,
          ...(route
            ? { provider: { baseUrl: route.baseUrl, token: route.token, model: route.model } }
            : {})
        })
        if (
          route?.native &&
          (!handle.identity.runtime.capabilities.includes(MERCURY_NATIVE_PROVIDERS) ||
            handle.identity.runtime.spendBudget?.mode !== 'hard')
        ) {
          await handle.terminate()
          throw new Error(
            'Mercury did not confirm native provider support and request authorization.'
          )
        }
        return await this.adopt(entry, release, handle, route)
      } catch (error) {
        route?.revoke()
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
    handle: MercuryOwnerHandle,
    route: MercuryOwnerRoute | null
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
      idleTimer: null,
      ...(route ? { revokeProvider: route.revoke } : {})
    }
    entry.running = owner
    void handle.exited.then(() => this.onExit(entry, owner))
    await rememberMercuryManifest(this.deps.mercuryRoot, release.manifest).catch(
      (error: unknown) => {
        console.warn('[mercury] release manifest not kept for rollback:', describe(error))
      }
    )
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
    owner.revokeProvider?.()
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
    // fenced before any retirement listener runs, so a reacquire from one waits for this drain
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
        // an owner still running was not proven stopped; it keeps the profile marked in use
        if (entry.running === owner && !owner.handle.running) {
          entry.running = null
        }
        this.notify()
      })
    const stopping = entry.stopping
    this.retireAll(owner, reason)
    return stopping
  }

  private retireAll(owner: RunningOwner, reason: MercuryRetirementReason): void {
    for (const lease of owner.leases) {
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

  private chooseRelease(entry: Entry): Promise<LaunchRelease> {
    return chooseMercuryRelease(this.deps, entry.paths.root, this.failedVersions)
  }

  /** Refuses, without touching the profile, while a process this run did not start may own it.
   *  Quirky never signals such a process: its pid can't be authenticated. */
  private async requireProfileFree(entry: Entry): Promise<void> {
    // an owner of ours whose drain was not confirmed may still hold the profile
    const owner = entry.running?.handle.running
      ? 'in-use'
      : await (this.deps.probeOwner ?? probeProfileOwner)(entry.paths.dataDir)
    if (owner === 'in-use') {
      throw profileInUse()
    }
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

  private recordFailure(entry: Entry): void {
    const now = (this.deps.now ?? Date.now)()
    entry.failures.push(now)
    entry.failures = entry.failures.filter((at) => now - at < this.options.crashLoopWindowMs)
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

function isLockHeld(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ELOCKED'
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : error === null ? '' : String(error)
}
