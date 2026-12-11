// Why: per-device tokens replace the shared runtime auth token for WebSocket
// (mobile) connections. Each paired device gets its own revocable token so
// compromising one device doesn't expose others. The registry is a simple
// JSON file with hardened permissions matching the runtime metadata pattern.
import { join } from 'node:path'
import type { DeviceScope } from '../../shared/runtime-types'
import { removeStaleDurableWriteTempFiles } from '../durable-file-write'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'
import { mintDeviceCredential } from './device-credential'
import { planDeviceKeyFork } from './device-key-fork'
import {
  isExchangeSignIn,
  usesOlderPairingMethod,
  planForkedTicketRetirement,
  planTicketExchange,
  promoteExchangedTicket
} from './pairing-ticket-exchange'
import { planIdleEphemeralPrune, withoutEphemeralRows } from './ephemeral-device-rows'
import {
  expiredPairingOffers,
  pendingPairingOffers,
  reusablePairingOffer,
  withoutExpiredOffers
} from './pairing-offer-expiry'
import { withDeviceSighting, type DeviceSightingFraming } from './device-sighting'
import { DeviceRegistryWriter } from './device-registry-disk-merge'
import type { RuntimePairingReach } from '../../shared/runtime-pairing-reach'
import type { DelegatedPhone } from '../../shared/delegated-mobile-device-contract'
import {
  planDelegatedMobileDevices,
  type DelegatedMobileDeviceEntry
} from './delegated-mobile-devices'
import type { RuntimeDeviceGrant } from './rpc/rpc-method-permission'
import { validGrants } from './device-registry-row-validation'
import {
  findTokenDevice,
  isStillAuthenticated,
  type AuthenticatedPrincipalBinding,
  lookupDeviceKeyRow,
  type DeviceEntry,
  type DeviceKeyLookup,
  type TokenDeviceEntry
} from './device-entry'
import type { MobilePushRegistration } from '../../shared/mobile-push-contract'
import type { NetworkSourceClass } from './rpc/network-source-class'

export type { DeviceScope }

export type { DeviceEntry, DeviceKeyLookup, TokenDeviceEntry }

// Why: a lastSeen refresh is pure bookkeeping, so coalesce reconnect bursts into one write instead of
// paying a secure-file rewrite (two synchronous PowerShell ACL spawns on Windows) per connection.
const LAST_SEEN_FLUSH_DELAY_MS = 250
// Unpersisted, a restart would refuse and prune a signed-in row as an expired unused offer.
const FIRST_SIGHTING_RETRY_MS = 60_000
const STALE_WRITE_TEMP_AGE_MS = 24 * 60 * 60 * 1000

export class DeviceRegistry {
  private readonly registryPath: string
  private devices: DeviceEntry[] = []
  /** Set when the registry exists but could not be read, which makes `devices` a lie to save from. */
  private registryUnreadable = false
  /** A parse failure, now or in an earlier run, means an unlisted device may still exist. */
  private registryDoubtful = false
  private corruptFilePending = false
  private pendingLastSeenFlush: NodeJS.Timeout | null = null
  /** First sightings this session, kept even when their persist failed. */
  private readonly seenDeviceIds = new Set<string>()
  private firstSightingRetryPending = false
  // Why: a first sighting whose persist threw still reports the pairing on the next sighting.
  private readonly pendingFirstPairingNotices = new Set<string>()
  private readonly writer: DeviceRegistryWriter

  constructor(userDataPath: string) {
    this.registryPath = join(userDataPath, DEVICE_REGISTRY_FILENAME)
    this.writer = new DeviceRegistryWriter(this.registryPath)
    // Why: a write killed between writeFile and rename (e.g. a crash mid-write, #20497) orphans its temp forever.
    void removeStaleDurableWriteTempFiles(this.registryPath, {
      minimumAgeMs: STALE_WRITE_TEMP_AGE_MS
    })
    this.load()
  }

  addDevice(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    offerTtlMs?: number,
    retireUnexchangedTicket = false,
    followDirectAddress = false
  ): TokenDeviceEntry {
    return this.createAndPersistDevice(
      this.devices,
      name,
      scope,
      pairingReach,
      grants,
      offerTtlMs,
      retireUnexchangedTicket,
      followDirectAddress
    )
  }

  private createAndPersistDevice(
    existingDevices: DeviceEntry[],
    name: string,
    scope: DeviceScope,
    pairingReach: RuntimePairingReach,
    grants: readonly RuntimeDeviceGrant[],
    offerTtlMs: number | undefined,
    retireUnexchangedTicket: boolean,
    followDirectAddress: boolean
  ): TokenDeviceEntry {
    const validatedGrants = validGrants(grants, scope)
    const pairedAt = Date.now()
    const entry: TokenDeviceEntry = {
      ...mintDeviceCredential(),
      name,
      scope,
      pairedAt,
      lastSeenAt: 0,
      ticket: true,
      pairingReach,
      ...(scope === 'mobile' && pairingReach === 'network' && followDirectAddress
        ? { followDirectAddress: true as const }
        : {}),
      ...(validatedGrants ? { grants: validatedGrants } : {}),
      ...(offerTtlMs !== undefined ? { offerExpiresAt: pairedAt + offerTtlMs } : {}),
      ...(retireUnexchangedTicket ? { retireUnexchangedTicket: true as const } : {})
    }
    const nextDevices = [...existingDevices, entry]
    // Why: a credential is not valid until its durable registry write succeeds.
    this.devices = this.save(nextDevices)
    return entry
  }

  // Why: coalesce repeated QR-regenerate clicks onto a single pending token.
  // Each call to addDevice() produces a valid auth credential; without
  // coalescing, every renderer call to mobile:getPairingQR (e.g. the new
  // copy-button flow that encourages regeneration) leaves an orphaned token
  // forever. Returns an existing never-scanned entry if present; otherwise
  // mints a new one and drops any stale pending entries.
  getOrCreatePendingDevice(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    offerTtlMs?: number,
    retireUnexchangedTicket = false,
    followDirectAddress = false
  ): TokenDeviceEntry {
    // Never show a QR for an offer an admin removed on disk.
    this.adoptExternalEdits({ fresh: true })
    const live = withoutExpiredOffers(this.devices, this.seenDeviceIds)
    if (live !== this.devices) {
      this.pruneExpiredOffers(live)
    }
    // Why: a pending token is reused only for the same grants, so re-advertising never widens one.
    const existing = this.getPendingDevice(
      scope,
      offerTtlMs,
      grants,
      retireUnexchangedTicket,
      pairingReach === 'this-computer',
      followDirectAddress
    )
    if (existing) {
      // Why: the same pending token can be re-advertised at a broader reach; widen it but never narrow it,
      // or a link already handed out for off-host use would stop being served after the next launch.
      const widen = pairingReach === 'network' && existing.pairingReach === 'this-computer'
      // Removed on disk meanwhile: mint a fresh offer rather than hand out a revoked one.
      const offered = widen ? this.setPairingReach(existing, 'network') : existing
      if (offered) {
        return offered
      }
    }
    return this.addDevice(
      name,
      scope,
      pairingReach,
      grants,
      offerTtlMs,
      retireUnexchangedTicket,
      followDirectAddress
    )
  }

  private setPairingReach(
    existing: TokenDeviceEntry,
    pairingReach: RuntimePairingReach
  ): TokenDeviceEntry | null {
    const updated: TokenDeviceEntry = { ...existing, pairingReach }
    return this.replaceRow(existing.deviceId, () => updated) ? updated : null
  }

  // Why: explicit rotation path for "Regenerate QR" — invalidates any
  // existing never-scanned token (e.g. one that was screenshotted, copied
  // to clipboard, or shown on a screen-share) and mints a fresh one. Without
  // this, getOrCreatePendingDevice keeps returning the same token forever
  // until a phone actually pairs, so users have no way to revoke a leaked
  // pre-pairing token.
  rotatePendingDevice(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    offerTtlMs?: number,
    retireUnexchangedTicket = false,
    followDirectAddress = false
  ): TokenDeviceEntry {
    // Why: a pending runtime device has no delegated children — its first auth sets lastSeenAt before any sync.
    const pending = new Set<DeviceEntry>(this.listPendingDevices(scope))
    const retainedDevices = this.devices.filter((d) => !pending.has(d))
    return this.createAndPersistDevice(
      retainedDevices,
      name,
      scope,
      pairingReach,
      grants,
      offerTtlMs,
      retireUnexchangedTicket,
      followDirectAddress
    )
  }

  listDelegatedMobileDevices(parentDeviceId: string): DeviceEntry[] {
    return this.devices.filter((device) => device.parentDeviceId === parentDeviceId)
  }

  /** Create-or-return one mobile child per phoneKey under `parent`, in `phones` order. */
  upsertDelegatedMobileDevices(
    parent: DeviceEntry,
    phones: readonly DelegatedPhone[]
  ): DelegatedMobileDeviceEntry[] {
    // Plan over the file as it is: an unchanged child removed on disk would skip the save's merge.
    this.adoptExternalEdits({ fresh: true })
    const { nextDevices, entries } = planDelegatedMobileDevices(this.devices, parent, phones)
    if (nextDevices !== this.devices) {
      this.devices = this.save(nextDevices)
    }
    // A child the file had already lost is dropped by the save: never hand out its token.
    return entries.filter((entry) => this.getDevice(entry.deviceId) !== null)
  }

  removeDevice(deviceId: string): boolean {
    const nextDevices = this.devices.filter((d) => d.deviceId !== deviceId)
    if (nextDevices.length === this.devices.length) {
      return false
    }
    // Why: persist before memory swap so a failed write does not drop a device
    // only in-process while disk still lists it (and vice versa on reload).
    this.devices = this.save(nextDevices)
    return true
  }

  getDevice(deviceId: string): DeviceEntry | null {
    return this.devices.find((d) => d.deviceId === deviceId) ?? null
  }

  /** The offer re-advertisement under `offerTtlMs` would reuse. */
  getPendingDevice(
    scope: DeviceScope = 'mobile',
    offerTtlMs?: number,
    grants: readonly RuntimeDeviceGrant[] = [],
    retireUnexchangedTicket = false,
    thisComputerOnly = false,
    followDirectAddress?: boolean
  ): TokenDeviceEntry | null {
    this.adoptExternalEdits({ fresh: true })
    return reusablePairingOffer(
      // Why: a code that must be retired is never handed out as one that stays a permanent token, or vice versa.
      this.listPendingDevices(scope).filter(
        (d) =>
          (d.retireUnexchangedTicket === true) === retireUnexchangedTicket &&
          (followDirectAddress === undefined ||
            (d.followDirectAddress === true) === followDirectAddress) &&
          (!thisComputerOnly || d.pairingReach === 'this-computer')
      ),
      validGrants(grants, scope) ?? [],
      offerTtlMs
    )
  }

  listPendingDevices(scope: DeviceScope): TokenDeviceEntry[] {
    return pendingPairingOffers(this.devices, scope, this.seenDeviceIds)
  }

  listExpiredPairingOffers(scope: DeviceScope): DeviceEntry[] {
    return expiredPairingOffers(this.devices, this.seenDeviceIds).filter((d) => d.scope === scope)
  }

  /** Passing null clears the registration (unregister, or a token the gateway reported dead). */
  setPushRegistration(deviceId: string, registration: MobilePushRegistration | null): boolean {
    return (
      this.getDevice(deviceId)?.scope === 'mobile' &&
      this.replaceRow(deviceId, (device) => {
        const { pushRegistration: _dropped, ...rest } = device
        return registration ? { ...rest, pushRegistration: registration } : rest
      })
    )
  }

  /** Records whether the phone's current connection renders chat rows as Chat; a no-op when unchanged. */
  setChatProviderIdentity(deviceId: string, declared: boolean): boolean {
    const device = this.getDevice(deviceId)
    if (device?.scope !== 'mobile') {
      return false
    }
    if ((device.chatProviderIdentity === true) === declared) {
      return true
    }
    return this.replaceRow(deviceId, (row) => {
      const { chatProviderIdentity: _dropped, ...rest } = row
      return declared ? { ...rest, chatProviderIdentity: true } : rest
    })
  }

  listDevices(options: { fresh?: boolean } = {}): readonly DeviceEntry[] {
    if (options.fresh) {
      this.adoptExternalEdits({ fresh: true })
    }
    return this.devices
  }

  validateToken(token: string): DeviceEntry | null {
    this.adoptExternalEdits()
    const device = findTokenDevice(this.devices, token, this.seenDeviceIds)
    // Why: a `quirky pair` code must not outlive its exchange window as a permanent bearer token.
    if (device?.retireUnexchangedTicket && usesOlderPairingMethod(device, this.devices)) {
      return null
    }
    return device && isExchangeSignIn(device, token) ? this.retirePairingToken(device) : device
  }

  /** Durable before the reply, so a client that stores the replacement can always sign in with it. */
  exchangePairingTicket(deviceId: string, presentedToken: string, exchangeToken: string): void {
    const next = planTicketExchange(this.devices, deviceId, presentedToken, exchangeToken)
    this.devices = this.save(next, { durable: true })
  }

  /** After an authenticated key sign-in; a failed write is retried on the next one. */
  retireForkedTicket(signedInDeviceId: string): void {
    const next = planForkedTicketRetirement(this.devices, signedInDeviceId)
    if (!next) {
      return
    }
    try {
      this.devices = this.save(next, { durable: true })
    } catch (error) {
      console.error('[runtime] Failed to retire a pairing code a browser replaced:', error)
    }
  }

  /** First sign-in with the replacement; a failed write keeps both tokens and retries next sign-in. */
  private retirePairingToken(device: DeviceEntry & { exchangeToken: string }): DeviceEntry {
    const promoted = promoteExchangedTicket(device)
    const next = this.devices.map((d) => (d === device ? promoted : d))
    try {
      this.devices = this.save(next, { durable: true })
      return promoted
    } catch (error) {
      console.error('[runtime] Failed to retire an exchanged pairing token:', error)
      return {
        ...device,
        token: device.exchangeToken,
        callerFingerprint: promoted.callerFingerprint
      }
    }
  }

  // Why: "unknown" must mean "readable and absent" — clients delete their key only on that verdict.
  lookupDeviceKey(deviceId: string): DeviceKeyLookup {
    this.adoptExternalEdits()
    const lookup = lookupDeviceKeyRow(this.getDevice(deviceId))
    return lookup.kind === 'unknown' && (this.registryUnreadable || this.registryDoubtful)
      ? { kind: 'unavailable' }
      : lookup
  }

  /** Forks `legacyDeviceId` into a keyed row; durable before it returns (security transition). */
  forkDeviceKey(
    legacyDeviceId: string,
    devicePublicKeyB64: string,
    label: string,
    options: { ephemeral?: boolean } = {}
  ): DeviceEntry {
    const fork = planDeviceKeyFork(
      this.devices,
      legacyDeviceId,
      devicePublicKeyB64,
      label,
      Date.now(),
      options
    )
    if (fork.created) {
      // Remembered so the link is never reported as an outdated client once session keys are gone.
      const next = options.ephemeral
        ? fork.nextDevices.map((device) =>
            device.deviceId === legacyDeviceId && device.servesSessionBrowsers !== true
              ? { ...device, servesSessionBrowsers: true as const }
              : device
          )
        : fork.nextDevices
      this.devices = this.save(next, { durable: true })
    }
    return fork.entry
  }

  /** Drops idle session-only rows; durable, since a removed row is a revocation. */
  pruneIdleEphemeralDevices(now: number, isLive: (deviceId: string) => boolean): string[] {
    const plan = planIdleEphemeralPrune(this.devices, now, isLive)
    if (plan.removed.length > 0) {
      this.devices = this.save(plan.nextDevices, { durable: true })
    }
    return plan.removed
  }

  /** The row an authenticated socket is still entitled to, or null once revoked or re-credentialed. */
  resolveAuthenticatedPrincipal(principal: AuthenticatedPrincipalBinding): DeviceEntry | null {
    this.adoptExternalEdits()
    const device = this.getDevice(principal.deviceId)
    return device && isStillAuthenticated(device, principal) ? device : null
  }

  updateLastSeen(
    deviceId: string,
    sourceClass?: NetworkSourceClass,
    framing?: DeviceSightingFraming
  ): void {
    // Why: a failed write must not leave a scanned device never-scanned on disk, where rotation drops it.
    this.seenDeviceIds.add(deviceId)
    const seenAt = Date.now()
    const sight = ({ offerExpiresAt: _paired, ...device }: DeviceEntry): DeviceEntry =>
      withDeviceSighting(
        seen(
          device.ticket === true && device.lastSeenAt === 0
            ? { ...device, ticketFirstSeenAt: seenAt }
            : device,
          seenAt,
          sourceClass
        ),
        seenAt,
        framing
      )
    try {
      this.replaceRow(deviceId, sight)
    } catch (error) {
      // Keep the sighting in memory so any later save writes it, and retry until one lands.
      this.devices = this.devices.map((d) => (d.deviceId === deviceId ? sight(d) : d))
      this.firstSightingRetryPending = true
      this.scheduleLastSeenFlush(FIRST_SIGHTING_RETRY_MS)
      throw error
    }
  }

  /**
   * Marks a device seen without blocking the caller on disk — the E2EE auth handshake runs this, and on
   * Windows every save spawns PowerShell synchronously to reapply the registry's ACL.
   * The first-ever sighting still persists inline: rotatePendingDevice drops entries that disk says were
   * never scanned, so only that 0 -> non-zero transition is load-bearing.
   * Returns the primary row on its first sighting, so the desktop can announce the new pairing.
   */
  updateLastSeenDeferred(
    deviceId: string,
    sourceClass?: NetworkSourceClass,
    framing?: DeviceSightingFraming
  ): DeviceEntry | null {
    const existing = this.getDevice(deviceId)
    if (!existing) {
      return null
    }
    if (existing.lastSeenAt === 0) {
      const isPrimary =
        existing.parentDeviceId === undefined &&
        existing.forkedFrom === undefined &&
        existing.ephemeral !== true
      if (isPrimary) {
        this.pendingFirstPairingNotices.add(deviceId)
      }
      this.updateLastSeen(deviceId, sourceClass, framing)
      return this.pendingFirstPairingNotices.delete(deviceId) ? existing : null
    }
    const seenAt = Date.now()
    this.devices = this.devices.map((device) =>
      device === existing
        ? withDeviceSighting(seen(device, seenAt, sourceClass), seenAt, framing)
        : device
    )
    this.scheduleLastSeenFlush(LAST_SEEN_FLUSH_DELAY_MS)
    return this.pendingFirstPairingNotices.delete(deviceId) ? existing : null
  }

  private scheduleLastSeenFlush(delayMs: number): void {
    if (this.pendingLastSeenFlush) {
      return
    }
    this.pendingLastSeenFlush = setTimeout(() => this.flushPendingLastSeen(), delayMs)
    // Why: bookkeeping must never hold the process open.
    this.pendingLastSeenFlush.unref?.()
  }

  /** Persists a deferred lastSeen refresh now; no-op when nothing is pending. */
  flushPendingLastSeen(): void {
    if (!this.pendingLastSeenFlush) {
      return
    }
    this.cancelPendingLastSeenFlush()
    // Why: matches the async hardening path — a failed bookkeeping write must not take down the runtime.
    try {
      this.devices = this.save(this.devices)
      this.firstSightingRetryPending = false
    } catch (error) {
      console.error('[runtime] Failed to persist device lastSeen:', error)
      if (this.firstSightingRetryPending) {
        this.scheduleLastSeenFlush(FIRST_SIGHTING_RETRY_MS)
      }
    }
  }

  private pruneExpiredOffers(live: DeviceEntry[]): void {
    this.saveOrLog({}, 'prune expired pairing offers', this.devices, live)
  }

  /** Auth checks see a disk removal (an admin revoke) within a second; `fresh` planners see it now. */
  private adoptExternalEdits(options: { fresh?: boolean } = {}): void {
    // An unreadable load refuses everything until restart; there is nothing to merge into.
    if (!this.registryUnreadable) {
      this.devices = this.writer.adoptExternalEdits(this.devices, options) ?? this.devices
    }
  }

  private saveOrLog(
    options: { durable?: boolean },
    action: string,
    before: readonly DeviceEntry[] = this.devices,
    next: readonly DeviceEntry[] = this.devices
  ): void {
    try {
      this.devices = this.save(next, options, before)
    } catch (error) {
      console.error(`[runtime] Failed to ${action}:`, error)
    }
  }

  private cancelPendingLastSeenFlush(): void {
    if (this.pendingLastSeenFlush) {
      clearTimeout(this.pendingLastSeenFlush)
      this.pendingLastSeenFlush = null
    }
  }

  private load(): void {
    const read = this.writer.read()
    this.registryUnreadable = read.unreadable
    this.registryDoubtful = read.doubtful
    this.corruptFilePending = read.corruptFilePending
    this.devices = withoutEphemeralRows(read.devices)
    // Why: a session-only browser's key died with the last host process; its row must not outlive it.
    if (this.devices.length !== read.devices.length) {
      this.saveOrLog({ durable: true }, 'drop session-only devices after restart', read.devices)
    }
  }

  // Why: persist before the memory swap so a failed write never leaves memory claiming what disk lacks.
  private replaceRow(deviceId: string, update: (device: DeviceEntry) => DeviceEntry): boolean {
    const index = this.devices.findIndex((candidate) => candidate.deviceId === deviceId)
    if (index === -1) {
      return false
    }
    const nextDevices = this.devices.map((device, candidateIndex) =>
      candidateIndex === index ? update(device) : device
    )
    this.devices = this.save(nextDevices)
    // False when the file had already lost the row: the update did not apply.
    return this.devices.some((candidate) => candidate.deviceId === deviceId)
  }

  private assertReadable(): void {
    if (this.registryUnreadable) {
      throw new Error(
        `Cannot read the device registry at ${this.registryPath}: the read failed. Refusing to overwrite it, which would revoke every paired device.`
      )
    }
    if (this.corruptFilePending) {
      this.writer.quarantineCorrupt()
      this.corruptFilePending = false
    }
  }

  /** Writes `devices` merged over the file as it is now (durable for security transitions); memory takes the result. */
  private save(
    devices: readonly DeviceEntry[],
    options: { durable?: boolean } = {},
    before: readonly DeviceEntry[] = this.devices
  ): DeviceEntry[] {
    this.assertReadable()
    const written = this.writer.write(before, devices, options)
    // Why: every registry save includes the latest in-memory timestamps, so a later timer would rewrite it.
    this.cancelPendingLastSeenFlush()
    return written
  }
}

function seen(device: DeviceEntry, seenAt: number, sourceClass?: NetworkSourceClass): DeviceEntry {
  return { ...device, lastSeenAt: seenAt, ...(sourceClass ? { lastSourceClass: sourceClass } : {}) }
}
