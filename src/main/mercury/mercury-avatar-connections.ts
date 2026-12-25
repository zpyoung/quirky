import { randomBytes } from 'node:crypto'
import {
  mercuryProvider,
  type MercuryConnect,
  type MercuryConnection,
  type MercuryConnectionSettings,
  type MercuryDestination
} from '../../shared/mercury-connections'
import {
  MERCURY_API_CONSENT_REVISION,
  MERCURY_MODEL_VALUES,
  type MercuryProfileBlock
} from '../../shared/mercury-profiles'
import type { MercuryProfileRecord, MercuryProfileSlot } from './mercury-profile-registry'
import type { MercuryProfileServiceDeps } from './mercury-profile-service'
import type { MercuryProfileSpending } from './mercury-profile-spending'
import { mercuryModelPrice, MERCURY_PRICE_BOOK } from './mercury-spend-prices'

type Apply = (write: () => Promise<void>) => Promise<void>

function sameDestination(left: MercuryDestination, right: MercuryDestination): boolean {
  return (
    left.provider === right.provider &&
    left.endpoint === right.endpoint &&
    left.group === right.group &&
    left.accountId === right.accountId
  )
}

function active(record: MercuryProfileRecord): MercuryConnection {
  return (
    record.active ?? {
      provider: 'anthropic',
      model: record.model,
      protocol: 'messages',
      billing: { kind: 'token', rates: MERCURY_PRICE_BOOK.models[record.model] }
    }
  )
}

/** Keeps credentials scoped to the confirmed account or endpoint throughout an Avatar switch. */
export class MercuryAvatarConnections {
  private switching = false

  constructor(
    private readonly deps: MercuryProfileServiceDeps,
    private readonly spending: MercuryProfileSpending,
    private readonly stopOwner: (slot: MercuryProfileSlot) => Promise<void>
  ) {}

  private saved(record: MercuryProfileRecord) {
    const current = { connection: active(record), credentialRef: record.credentialRef }
    const entries = [...(record.saved ?? []), ...(record.active ? [] : [current])]
    // Older versions could store Anthropic twice; the last entry is the current one.
    const latest = entries.filter(
      (item) =>
        item === entries.findLast((other) => sameDestination(other.connection, item.connection))
    )
    return this.deps.credentials.summary(record.credentialRef)
      ? latest
      : latest.filter((item) => item !== current)
  }

  settings(slot: MercuryProfileSlot, local: boolean): MercuryConnectionSettings {
    const record = this.deps.registry.get(slot)
    const connection = active(record)
    const { provider, model, protocol, billing } = connection
    return {
      active: local ? connection : { provider, model, protocol, billing: { kind: billing.kind } },
      saved: local ? this.saved(record).map((item) => item.connection) : [],
      revision: record.connectionRevision ?? 0,
      supported: this.deps.nativeProviders?.() === true,
      local,
      limitApplies: this.spending.limitApplies(slot, 'token')
    }
  }

  blocked(slot: MercuryProfileSlot, record: MercuryProfileRecord): MercuryProfileBlock | null {
    if (this.switching && slot.role === 'avatar') {
      return 'connection-required'
    }
    const connection = record.active
    if (!connection) {
      return this.deps.credentials.summary(record.credentialRef) ? null : 'credential-missing'
    }
    if (!this.deps.nativeProviders?.()) {
      return 'provider-update'
    }
    if (
      !record.saved?.some(
        (item) =>
          item.credentialRef === record.credentialRef &&
          sameDestination(item.connection, connection)
      ) ||
      (mercuryProvider(connection.provider).kind === 'key' &&
        !this.deps.credentials.summary(record.credentialRef))
    ) {
      return 'connection-required'
    }
    if (
      connection.billing.kind === 'token' &&
      !connection.billing.rates &&
      this.spending.limitApplies(slot)
    ) {
      return 'rates-required'
    }
    return null
  }

  requireLegacy(slot: MercuryProfileSlot): void {
    if (slot.role === 'avatar' && (this.switching || this.deps.registry.get(slot).active)) {
      throw new Error('Use Avatar connection settings on the host to change this provider.')
    }
  }

  private requireCurrent(slot: MercuryProfileSlot, revision: number): MercuryProfileRecord {
    if (slot.role !== 'avatar' || !this.deps.nativeProviders?.()) {
      throw new Error('Update Mercury to use Avatar connections.')
    }
    const record = this.deps.registry.get(slot)
    if ((record.connectionRevision ?? 0) !== revision) {
      throw new Error('The connection changed. Review it again.')
    }
    return record
  }

  private key(record: MercuryProfileRecord, destination: MercuryDestination, apiKey?: string) {
    const entry = this.saved(record).find((item) => sameDestination(item.connection, destination))
    const kind = mercuryProvider(destination.provider).kind
    if (kind === 'account' && apiKey) {
      throw new Error('Select an account instead of entering a key.')
    }
    const key = apiKey ?? (entry ? this.deps.credentials.open(entry.credentialRef) : null)
    if (
      destination.provider === 'anthropic' &&
      key &&
      !/^sk-ant-[A-Za-z0-9_-]{16,256}$/.test(key)
    ) {
      throw new Error('Enter an Anthropic API key.')
    }
    return key
  }

  get accounts() {
    if (!this.deps.accounts || !this.deps.nativeProviders?.()) {
      throw new Error('Update Mercury to use Avatar connections.')
    }
    return this.deps.accounts
  }

  models(slot: MercuryProfileSlot, destination: MercuryDestination, apiKey?: string) {
    return this.accounts.models(
      destination,
      this.key(this.deps.registry.get(slot), destination, apiKey)
    )
  }

  private async resolve(
    slot: MercuryProfileSlot,
    input: MercuryConnect,
    key: string | null
  ): Promise<MercuryConnection> {
    const connection = input.connection
    const { provider, model, billing } = connection
    const { kind } = mercuryProvider(provider)
    if (kind === 'key' && !key) {
      throw new Error('Enter an API key for this connection.')
    }
    if (kind === 'account') {
      const accounts = await this.accounts.accounts(provider)
      if (!accounts.some((account) => account.id === connection.accountId)) {
        throw new Error('Reconnect this account before using it.')
      }
    }
    const catalogRouted =
      provider === 'opencode_go' || provider === 'commandcode' || provider === 'cliproxyapi'
    const standard = provider === 'anthropic' ? mercuryModelPrice(MERCURY_PRICE_BOOK, model) : null
    let rates = standard ?? undefined
    if (catalogRouted || provider === 'openrouter' || provider === 'nous') {
      const catalog = await this.accounts.models(connection, key)
      const offered = catalog.find((item) => item.id === model && item.group === connection.group)
      if (catalogRouted && offered && offered.protocol !== connection.protocol) {
        throw new Error('Refresh the provider’s models and choose a supported route.')
      }
      rates = offered?.rates
    }
    if (billing.kind === 'flat') {
      return connection
    }
    rates ??= billing.rates
    if (!rates && this.spending.limitApplies(slot, 'token')) {
      throw new Error('Enter rates for this model before using a spending limit.')
    }
    return { ...connection, billing: rates ? { kind: 'token', rates } : { kind: 'token' } }
  }

  private async replace(
    slot: MercuryProfileSlot,
    revision: number,
    apply: Apply,
    persist: (record: MercuryProfileRecord) => void
  ): Promise<void> {
    if (this.switching) {
      throw new Error('Another connection change is in progress.')
    }
    await apply(async () => {
      if (this.switching) {
        throw new Error('Another connection change is in progress.')
      }
      this.requireCurrent(slot, revision)
      this.switching = true
      try {
        const ref = this.deps.registry.ref(slot)
        if ((await this.deps.unsettledWork(ref)) !== 0) {
          throw new Error('Wait for Avatar to finish its current turn.')
        }
        await this.stopOwner(slot)
        persist(this.requireCurrent(slot, revision))
      } finally {
        this.switching = false
      }
    })
  }

  async connect(slot: MercuryProfileSlot, input: MercuryConnect, apply: Apply): Promise<void> {
    const record = this.requireCurrent(slot, input.revision)
    const key = this.key(record, input.connection, input.apiKey)
    const connection = await this.resolve(slot, input, key)
    const legacy =
      connection.provider === 'anthropic'
        ? MERCURY_MODEL_VALUES.find((model) => model === connection.model)
        : undefined
    let dropped: string[] = []
    await this.replace(slot, input.revision, apply, (current) => {
      const saved = this.saved(current)
      const old = saved.find((item) => sameDestination(item.connection, connection))
      const credentialRef =
        old && !input.apiKey ? old.credentialRef : randomBytes(16).toString('hex')
      const kept = [
        ...saved.filter((item) => item !== old),
        ...(legacy ? [] : [{ connection, credentialRef }])
      ]
      if (input.apiKey) {
        this.deps.credentials.save(credentialRef, input.apiKey)
      }
      try {
        this.deps.registry.update(slot, () => ({
          credentialRef,
          model: legacy ?? current.model,
          active: legacy ? undefined : connection,
          saved: kept,
          providerFault: null,
          consent: {
            acceptedAt: this.deps.now?.() ?? Date.now(),
            revision: MERCURY_API_CONSENT_REVISION
          }
        }))
      } catch (error) {
        if (input.apiKey) {
          this.deps.credentials.remove(credentialRef)
        }
        throw error
      }
      const inUse = new Set([credentialRef, ...kept.map((item) => item.credentialRef)])
      dropped = [...saved, ...(current.saved ?? [])]
        .map((item) => item.credentialRef)
        .filter((ref) => !inUse.has(ref))
    })
    for (const ref of dropped) {
      this.deps.credentials.remove(ref)
    }
  }

  async disconnect(
    slot: MercuryProfileSlot,
    destination: MercuryDestination,
    revision: number,
    apply: Apply
  ): Promise<void> {
    const current = this.requireCurrent(slot, revision)
    const entry = this.saved(current).find((item) => sameDestination(item.connection, destination))
    if (!entry) {
      throw new Error('This connection is no longer saved.')
    }
    const selected = entry.credentialRef === current.credentialRef
    const stored = current.saved ?? []
    const forget = () => {
      this.requireCurrent(slot, revision)
      this.deps.registry.update(slot, () => ({
        saved: stored.filter((item) => !sameDestination(item.connection, destination)),
        ...(selected ? { active: current.active, consent: null, providerFault: null } : {})
      }))
    }
    if (selected) {
      await this.replace(slot, revision, apply, forget)
    } else {
      forget()
    }
    for (const item of [entry, ...stored]) {
      if (sameDestination(item.connection, destination)) {
        this.deps.credentials.remove(item.credentialRef)
      }
    }
    if (destination.accountId) {
      await this.accounts.disconnect(destination.provider, destination.accountId)
    }
  }
}
