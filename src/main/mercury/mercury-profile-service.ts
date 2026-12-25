// The owner's controls over each Mercury profile on this host, and the one place that decides
// whether a profile may take a turn. Launch eligibility, the relay's per-request admission and the
// settings Quirky shows all read the same readiness, so no client can start what main refuses.

import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  MERCURY_API_CONSENT_REVISION,
  mercuryBlockText,
  type MercuryEngine,
  type MercuryMigrationPreview,
  type MercuryModel,
  type MercuryProfileReadiness,
  type MercuryProfileStatus,
  type MercuryProviderFault,
  type MercuryResetPreview,
  type MercuryRuntimeAvailability,
  type MercurySoulReview,
  type MercuryTriggerBlock
} from '../../shared/mercury-profiles'
import type { MercuryMessagesRelay, MercuryRouteRefusal } from './mercury-messages-relay'
import type { MercuryOwnerRoute } from './mercury-runtime-manager'
import {
  mercuryProfileKey,
  type MercuryProfilePaths,
  type MercuryProfileRef
} from './mercury-profile-store'
import type {
  MercuryProfileRecord,
  MercuryProfileRegistry,
  MercuryProfileSlot
} from './mercury-profile-registry'
import type { MercuryProviderCredentials } from './mercury-provider-credentials'
import type { MercuryAccounts } from './mercury-accounts'
import { MercuryAvatarConnections } from './mercury-avatar-connections'
import { MercuryProfileSpending, type MercuryTurnBudget } from './mercury-profile-spending'
import {
  revokeAndRetireOwner,
  stopMercuryProfile,
  MercuryStopIncompleteError,
  type MercuryStopStep
} from './mercury-profile-stop'
import type { MercurySpendLedger } from './mercury-spend-ledger'
import type { MercurySubmissionSpend } from './mercury-spend-turn'
import { soulHash } from '../bots/bot-home'

const SOUL_FILE = 'SOUL.md'

export type MercuryProfileServiceDeps = {
  registry: MercuryProfileRegistry
  credentials: MercuryProviderCredentials
  accounts?: MercuryAccounts
  nativeProviders?: () => boolean
  relay: Pick<MercuryMessagesRelay, 'issue' | 'revokeProfile' | 'revokeCredential'>
  ledger: MercurySpendLedger
  runtime: () => MercuryRuntimeAvailability
  /** Stops a profile's owner; its admitted work settles there and nothing reconnects. */
  retireOwner: (ref: MercuryProfileRef) => Promise<void>
  /** Fences a profile's session client before its owner stops or its store changes. */
  closeSessions: (ref: MercuryProfileRef) => Promise<void>
  /** Turns on the profile's store that haven't settled; throws when the store can't be read. */
  unsettledWork: (ref: MercuryProfileRef) => Promise<number>
  /** A bot's confirmed SOUL.md text, null for a bot that doesn't exist or was deleted. */
  confirmedSoul: (botId: string) => string | null
  /** Offers Mercury's SOUL.md as a pending edit through Bots' own review; false if one waits. */
  offerSoul: (botId: string, text: string) => Promise<boolean>
  /** How many Claude conversations a profile keeps readable after a switch. */
  conversationCount: (slot: MercuryProfileSlot) => number
  dataPaths: (ref: MercuryProfileRef) => MercuryProfilePaths
  now?: () => number
}

export class MercuryProfileRefusedError extends Error {
  constructor(
    readonly reason: MercuryProfileReadiness | { state: 'trigger'; reason: MercuryTriggerBlock }
  ) {
    super(
      reason.state === 'ready' ? 'This Mercury profile is ready.' : mercuryBlockText(reason.reason)
    )
  }
}

/** A reset that would strand work it can't account for. */
export class MercuryResetRefusedError extends Error {
  constructor(readonly unsettled: number | null) {
    super(
      unsettled === null
        ? "Quirky couldn't read this profile's open turns, so it won't reset the store."
        : `${unsettled} turn${unsettled === 1 ? '' : 's'} on this profile haven't settled. Resolve them in the chat, then reset.`
    )
  }
}

export class MercuryProfileService {
  private readonly resetting = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private readonly slotsByKey = new Map<string, MercuryProfileSlot>()
  private readonly launches = new Map<string, string>()
  /** Limits, estimates and per-turn grants for every profile here. */
  readonly spending: MercuryProfileSpending
  readonly connections: MercuryAvatarConnections

  constructor(private readonly deps: MercuryProfileServiceDeps) {
    this.spending = new MercuryProfileSpending({
      ledger: deps.ledger,
      profileKey: (slot) => mercuryProfileKey(this.ref(slot)),
      model: (slot) => deps.registry.get(slot).model,
      connection: (slot) => deps.registry.get(slot).active,
      launchId: (profileKey) => this.launches.get(profileKey) ?? null,
      notify: () => this.notify()
    })
    this.connections = new MercuryAvatarConnections(deps, this.spending, (slot) =>
      this.stopOwner(slot)
    )
    deps.registry.onChange(() => this.notify())
    deps.credentials.onChange((credentialRef) => deps.relay.revokeCredential(credentialRef))
  }

  ref(slot: MercuryProfileSlot): MercuryProfileRef {
    return this.deps.registry.ref(slot)
  }

  record(slot: MercuryProfileSlot): MercuryProfileRecord {
    return this.deps.registry.get(slot)
  }

  engine(slot: MercuryProfileSlot): MercuryEngine {
    return this.deps.registry.get(slot).engine
  }

  readiness(slot: MercuryProfileSlot): MercuryProfileReadiness {
    const record = this.deps.registry.get(slot)
    const blocked = (
      reason: Extract<MercuryProfileReadiness, { state: 'blocked' }>['reason'],
      retryAt?: number | null
    ): MercuryProfileReadiness => ({ state: 'blocked', reason, ...(retryAt ? { retryAt } : {}) })
    if (this.resetting.has(mercuryProfileKey(this.ref(slot)))) {
      return blocked('resetting')
    }
    if (record.archivedAt !== null) {
      return blocked('archived')
    }
    if (record.paused) {
      return blocked('paused')
    }
    if (!this.deps.runtime().available) {
      return blocked('runtime-unavailable')
    }
    if (!this.deps.credentials.protectionAvailable()) {
      return blocked('secret-protection-unavailable')
    }
    const missing = this.connections.blocked(slot, record)
    if (missing) {
      return blocked(missing)
    }
    if (record.consent?.revision !== MERCURY_API_CONSENT_REVISION) {
      return blocked('consent-required')
    }
    const fault = record.providerFault
    if (fault && (fault.retryAt === null || fault.retryAt > this.now())) {
      return blocked(fault.kind, fault.retryAt)
    }
    if (record.soulConflictHash !== null) {
      return blocked('soul-conflict')
    }
    return { state: 'ready' }
  }

  /** Main's launch gate: a profile that isn't ready never starts, no turn starts on a limit with
   *  no room left, and work you didn't send starts only on a metering owner, with your opt-in and
   *  a limit in force. */
  requireEligible(slot: MercuryProfileSlot, trigger: 'owner' | 'unattended'): void {
    const readiness = this.readiness(slot)
    if (readiness.state !== 'ready') {
      throw new MercuryProfileRefusedError(readiness)
    }
    const spend = this.spending.block(slot)
    if (spend) {
      throw new MercuryProfileRefusedError({ state: 'trigger', reason: spend.reason })
    }
    if (trigger !== 'owner' && !this.spending.unattendedReady(slot)) {
      throw new MercuryProfileRefusedError({ state: 'trigger', reason: 'unattended-unmetered' })
    }
  }

  /** How one turn you sent may spend; the relay refuses every call it doesn't cover. */
  openOwnerTurn(slot: MercuryProfileSlot, turnKey: string): MercurySubmissionSpend {
    this.requireEligible(slot, 'owner')
    return this.spending.turn(slot, turnKey, 'owner', null)
  }

  /** How one unattended turn, such as a wake or an assignment, may spend within its own budget. */
  openUnattendedTurn(
    slot: MercuryProfileSlot,
    turnKey: string,
    budget: MercuryTurnBudget
  ): MercurySubmissionSpend {
    this.requireEligible(slot, 'unattended')
    return this.spending.turn(slot, turnKey, 'unattended', budget)
  }

  status(slot: MercuryProfileSlot): MercuryProfileStatus {
    const record = this.deps.registry.get(slot)
    const credential = this.deps.credentials.summary(record.credentialRef)
    return {
      profileKey: mercuryProfileKey(this.ref(slot)),
      role: slot.role,
      botId: slot.role === 'bot' ? slot.botId : null,
      engine: record.engine,
      model: record.model,
      storeGeneration: record.storeGeneration,
      paused: record.paused,
      archivedAt: record.archivedAt,
      consent: record.consent,
      credential: {
        present: credential !== null,
        fingerprint: credential?.fingerprint ?? null,
        updatedAt: credential?.updatedAt ?? null
      },
      readiness: this.readiness(slot),
      providerFault: record.providerFault,
      soul:
        slot.role === 'bot'
          ? { appliedHash: record.soulAppliedHash, conflict: record.soulConflictHash !== null }
          : null
    }
  }

  setEngine(slot: MercuryProfileSlot, engine: MercuryEngine): MercuryProfileStatus {
    this.deps.registry.update(slot, () => ({ engine }))
    return this.status(slot)
  }

  /** The owner restarts on its next turn under the new model; the relay refuses the old one now. */
  async setModel(slot: MercuryProfileSlot, model: MercuryModel): Promise<MercuryProfileStatus> {
    this.connections.requireLegacy(slot)
    this.deps.registry.update(slot, () => ({ model }))
    await this.stopOwner(slot)
    return this.status(slot)
  }

  async setCredential(slot: MercuryProfileSlot, apiKey: string): Promise<MercuryProfileStatus> {
    this.connections.requireLegacy(slot)
    const record = this.deps.registry.get(slot)
    this.deps.credentials.save(record.credentialRef, apiKey)
    this.deps.registry.update(slot, () => ({ providerFault: null }))
    await this.stopOwner(slot)
    return this.status(slot)
  }

  async clearCredential(slot: MercuryProfileSlot): Promise<MercuryProfileStatus> {
    this.connections.requireLegacy(slot)
    this.deps.credentials.remove(this.deps.registry.get(slot).credentialRef)
    await this.stopOwner(slot)
    return this.status(slot)
  }

  async setConsent(
    slot: MercuryProfileSlot,
    revision: number,
    accepted: boolean
  ): Promise<MercuryProfileStatus> {
    if (accepted) {
      this.connections.requireLegacy(slot)
    }
    if (accepted && revision !== MERCURY_API_CONSENT_REVISION) {
      throw new Error('That consent wording is out of date; review it again.')
    }
    this.deps.registry.update(slot, () => ({
      consent: accepted ? { acceptedAt: this.now(), revision } : null
    }))
    if (!accepted) {
      await revokeAndRetireOwner(this.deps, this.ref(slot))
    }
    return this.status(slot)
  }

  /** Pausing never depends on the spending record: admission is blocked, routes and the owner end,
   *  and only then is the record told, so a record that can't be written can't keep a profile
   *  running. Throws `MercuryStopIncompleteError` naming each step that failed. Resuming lifts
   *  the record's pause first, so a record that can't be read keeps the profile paused. */
  async setPaused(slot: MercuryProfileSlot, paused: boolean): Promise<MercuryProfileStatus> {
    if (!paused) {
      this.spending.setPaused(slot, false)
      this.deps.registry.update(slot, () => ({ paused: false }))
      return this.status(slot)
    }
    const failed: { step: MercuryStopStep; error: unknown }[] = []
    try {
      this.deps.registry.update(slot, () => ({ paused: true }))
    } catch (error) {
      failed.push({ step: 'pause', error })
    }
    const stop = await stopMercuryProfile(this.deps, this.ref(slot))
    failed.push(...stop.failed)
    try {
      this.spending.setPaused(slot, true)
    } catch (error) {
      failed.push({ step: 'spend-record', error })
    }
    if (failed.length > 0) {
      throw new MercuryStopIncompleteError(failed, stop.ownerStopped)
    }
    return this.status(slot)
  }

  /** Archiving stops new turns and keeps everything; deleting a store is a separate decision. */
  async setArchived(slot: MercuryProfileSlot, archived: boolean): Promise<MercuryProfileStatus> {
    this.deps.registry.update(slot, (record) => ({
      archivedAt: archived ? (record.archivedAt ?? this.now()) : null
    }))
    if (archived) {
      await this.stopOwner(slot)
    }
    return this.status(slot)
  }

  migrationPreview(slot: MercuryProfileSlot): MercuryMigrationPreview {
    const record = this.deps.registry.get(slot)
    const soul = slot.role === 'bot' && this.deps.confirmedSoul(slot.botId) !== null
    return {
      profileKey: mercuryProfileKey(this.ref(slot)),
      carried: { definition: slot.role === 'bot', soul, model: record.model },
      conversationsKept: this.deps.conversationCount(slot),
      notImported: ['credentials', 'private-memory', 'tool-grants']
    }
  }

  /** The profile's unsettled turns, or null when they can't be read; never a guessed zero. */
  unsettled(slot: MercuryProfileSlot): Promise<number | null> {
    return this.deps.unsettledWork(this.ref(slot)).catch(() => null)
  }

  private async requireSettled(slot: MercuryProfileSlot): Promise<void> {
    const unsettled = await this.unsettled(slot)
    if (unsettled !== 0) {
      throw new MercuryResetRefusedError(unsettled)
    }
  }

  resetPreview(slot: MercuryProfileSlot, unsettled: number | null): MercuryResetPreview {
    const { storeGeneration } = this.deps.registry.get(slot)
    return {
      profileKey: mercuryProfileKey(this.ref(slot)),
      storeGeneration,
      nextGeneration: storeGeneration + 1,
      unsettled
    }
  }

  /**
   * A fresh, empty store under a new generation. New starts are fenced first; an unsettled or
   * unreadable turn then refuses the reset before the old client closes, so the chat running it
   * stays live. The open turns are counted again once that client is fenced, and refuse the reset
   * the same way, so that work stays recoverable on the old store. Only then are the
   * routes revoked and the owner drained. The old store stays on disk, and no key, memory or grant
   * is carried into the new one.
   */
  async reset(slot: MercuryProfileSlot, fromGeneration: number): Promise<MercuryProfileStatus> {
    const before = this.deps.registry.get(slot)
    if (before.storeGeneration !== fromGeneration) {
      throw new Error('This profile was already reset; review it again before resetting.')
    }
    const oldRef = this.ref(slot)
    const oldKey = mercuryProfileKey(oldRef)
    if (this.resetting.has(oldKey)) {
      throw new Error('This profile is already being reset.')
    }
    this.resetting.add(oldKey)
    this.notify()
    try {
      await this.requireSettled(slot)
      await this.deps.closeSessions(oldRef)
      await this.requireSettled(slot)
      this.deps.relay.revokeProfile(oldKey)
      await this.deps.retireOwner(oldRef)
      this.deps.registry.advanceGeneration(slot, fromGeneration)
      this.deps.credentials.remove(before.credentialRef)
      for (const saved of before.saved ?? []) {
        if (saved.credentialRef !== before.credentialRef) {
          this.deps.credentials.remove(saved.credentialRef)
        }
      }
      return this.status(slot)
    } finally {
      this.resetting.delete(oldKey)
      this.notify()
    }
  }

  /** The relay route for one owner launch; a stale generation or host never gets one. */
  async providerRoute(ref: MercuryProfileRef): Promise<MercuryOwnerRoute> {
    const slot = slotOf(ref)
    const current = this.ref(slot)
    if (mercuryProfileKey(current) !== mercuryProfileKey(ref)) {
      throw new MercuryProfileRefusedError({ state: 'blocked', reason: 'profile-mismatch' })
    }
    const profileKey = mercuryProfileKey(ref)
    if (this.resetting.has(profileKey)) {
      throw new MercuryProfileRefusedError({ state: 'blocked', reason: 'resetting' })
    }
    this.slotsByKey.set(profileKey, slot)
    const record = this.deps.registry.get(slot)
    const connection = record.active
    const route = await this.deps.relay.issue({
      profileKey,
      credentialRef: record.credentialRef,
      ...(connection
        ? {
            connection,
            authorizeUpstream: () =>
              this.connections.accounts.authorize(
                connection,
                this.deps.credentials.open(record.credentialRef)
              )
          }
        : {}),
      admit: () => this.admit(slot, profileKey, record)
    })
    this.launches.set(profileKey, route.launchId)
    return { ...route, model: connection?.model ?? record.model, native: !!connection }
  }

  /** Before each start: Mercury runs the SOUL.md Quirky confirmed, or a changed copy waits for you. */
  async prepareProfile(ref: MercuryProfileRef, paths: MercuryProfilePaths): Promise<void> {
    if (ref.role !== 'bot') {
      return
    }
    const slot = slotOf(ref)
    const confirmed = this.deps.confirmedSoul(ref.botId)
    if (confirmed === null) {
      throw new MercuryProfileRefusedError({ state: 'blocked', reason: 'archived' })
    }
    const record = this.deps.registry.get(slot)
    const file = await readOptional(join(paths.dataDir, SOUL_FILE))
    const current = file === null ? null : soulHash(file)
    const wanted = soulHash(confirmed)
    if (current === wanted) {
      this.deps.registry.update(slot, () => ({ soulAppliedHash: wanted, soulConflictHash: null }))
      return
    }
    if (current !== null && current !== record.soulAppliedHash) {
      this.deps.registry.update(slot, () => ({ soulConflictHash: current }))
      throw new MercuryProfileRefusedError({ state: 'blocked', reason: 'soul-conflict' })
    }
    await writeWhole(join(paths.dataDir, SOUL_FILE), confirmed)
    this.deps.registry.update(slot, () => ({ soulAppliedHash: wanted, soulConflictHash: null }))
  }

  async soulReview(botId: string, quirkyProfileId: string): Promise<MercurySoulReview | null> {
    const slot: MercuryProfileSlot = { quirkyProfileId, role: 'bot', botId }
    const record = this.deps.registry.get(slot)
    const confirmed = this.deps.confirmedSoul(botId)
    if (record.soulConflictHash === null || confirmed === null) {
      return null
    }
    const mercury = await readOptional(join(this.deps.dataPaths(this.ref(slot)).dataDir, SOUL_FILE))
    if (mercury === null) {
      return null
    }
    return { botId, hash: soulHash(mercury), confirmed, mercury }
  }

  /** Settles a changed Mercury SOUL.md you reviewed: Mercury goes back to the confirmed text, and
   *  with `review-mercury` its version becomes a pending edit in the bot's own SOUL.md review. */
  async soulResolve(
    botId: string,
    quirkyProfileId: string,
    hash: string,
    choice: 'keep-quirky' | 'review-mercury'
  ): Promise<MercuryProfileStatus> {
    const review = await this.soulReview(botId, quirkyProfileId)
    if (review === null || review.hash !== hash) {
      throw new Error("Mercury's SOUL.md changed since you looked; review it again.")
    }
    if (choice === 'review-mercury' && !(await this.deps.offerSoul(botId, review.mercury))) {
      throw new Error('Another SOUL.md edit already waits for you. Settle that one first.')
    }
    const slot: MercuryProfileSlot = { quirkyProfileId, role: 'bot', botId }
    await writeWhole(join(this.deps.dataPaths(this.ref(slot)).dataDir, SOUL_FILE), review.confirmed)
    this.deps.registry.update(slot, () => ({
      soulAppliedHash: soulHash(review.confirmed),
      soulConflictHash: null
    }))
    return this.status(slot)
  }

  /** What the relay learned from Anthropic about a profile's key; a success clears a rate limit. */
  onProviderFault(profileKey: string, fault: MercuryProviderFault | null): void {
    const slot = this.slotsByKey.get(profileKey)
    if (!slot || mercuryProfileKey(this.ref(slot)) !== profileKey) {
      return
    }
    const current = this.deps.registry.get(slot).providerFault
    if (
      fault === null &&
      current?.kind !== 'rate-limited' &&
      !(
        current?.kind === 'credit-exhausted' &&
        current.retryAt !== null &&
        current.retryAt <= this.now()
      )
    ) {
      return
    }
    if (JSON.stringify(current) !== JSON.stringify(fault)) {
      this.deps.registry.update(slot, () => ({ providerFault: fault }))
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private admit(
    slot: MercuryProfileSlot,
    profileKey: string,
    launch: MercuryProfileRecord
  ): { model: string } | MercuryRouteRefusal {
    const record = this.deps.registry.get(slot)
    if (
      mercuryProfileKey(this.ref(slot)) !== profileKey ||
      record.credentialRef !== launch.credentialRef ||
      record.active?.model !== launch.active?.model ||
      record.active?.protocol !== launch.active?.protocol
    ) {
      return { status: 409, message: mercuryBlockText('profile-mismatch') }
    }
    const readiness = this.readiness(slot)
    // a reset fences new turns only; the open one finishes, and the reset counts it afterwards
    if (readiness.state === 'blocked' && readiness.reason !== 'resetting') {
      return {
        status: readiness.reason === 'rate-limited' ? 429 : 403,
        message: mercuryBlockText(readiness.reason)
      }
    }
    return { model: record.active?.model ?? record.model }
  }

  /** Ends the profile's chats, routes and owner; its next chat starts a fresh client and owner. */
  private async stopOwner(slot: MercuryProfileSlot): Promise<void> {
    const { failed, ownerStopped } = await stopMercuryProfile(this.deps, this.ref(slot))
    if (failed.length > 0) {
      throw new MercuryStopIncompleteError(failed, ownerStopped)
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

export function slotOf(ref: MercuryProfileRef): MercuryProfileSlot {
  return ref.role === 'bot'
    ? { quirkyProfileId: ref.quirkyProfileId, role: 'bot', botId: ref.botId }
    : { quirkyProfileId: ref.quirkyProfileId, role: 'avatar' }
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function writeWhole(path: string, text: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}
