// Which Mercury identity each Avatar and Bot of a Quirky profile has on this host, and the owner
// choices around it: engine, model, pause, archive, consent and the store generation a reset moved
// to. Holds no credential: a profile names its sealed key only by a random reference.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  MERCURY_DEFAULT_MODEL,
  MERCURY_ENGINE_VALUES,
  MERCURY_MODEL_VALUES,
  type MercuryEngine,
  type MercuryProfileTarget
} from '../../shared/mercury-profiles'
import { MercuryConnectionSchema } from '../../shared/mercury-connections'
import type { MercuryProfileRef } from './mercury-profile-store'

const REGISTRY_FILE = 'quirky-profiles.json'

const CredentialRef = z.string().regex(/^[0-9a-f]{32}$/)
const SavedConnection = z.strictObject({
  connection: MercuryConnectionSchema,
  credentialRef: CredentialRef
})

const recordSchema = z.strictObject({
  engine: z.enum(MERCURY_ENGINE_VALUES),
  model: z.enum(MERCURY_MODEL_VALUES),
  storeGeneration: z.number().int().min(0),
  paused: z.boolean(),
  archivedAt: z.number().nullable(),
  consent: z.strictObject({ acceptedAt: z.number(), revision: z.number().int() }).nullable(),
  providerFault: z
    .strictObject({
      kind: z.enum(['credential-rejected', 'rate-limited', 'credit-exhausted']),
      at: z.number(),
      retryAt: z.number().nullable()
    })
    .nullable(),
  soulAppliedHash: z.string().nullable(),
  /** The Mercury SOUL.md hash that differs from what Quirky applied, until you review it. */
  soulConflictHash: z.string().nullable(),
  credentialRef: CredentialRef,
  connectionRevision: z.number().int().nonnegative().optional(),
  active: MercuryConnectionSchema.optional(),
  saved: z.array(SavedConnection).optional(),
  updatedAt: z.number()
})
export type MercuryProfileRecord = z.infer<typeof recordSchema>

const fileSchema = z.strictObject({
  version: z.literal(1),
  /** Random per data folder, so two hosts sharing a Quirky profile id never share a store key. */
  hostScopeId: z.string().regex(/^[0-9a-f]{32}$/),
  profiles: z.record(z.string(), recordSchema)
})
type RegistryFile = z.infer<typeof fileSchema>

export type MercuryProfileSlot = { quirkyProfileId: string } & MercuryProfileTarget

function slotKey(slot: MercuryProfileSlot): string {
  return slot.role === 'bot'
    ? `${slot.quirkyProfileId}/bot/${slot.botId}`
    : `${slot.quirkyProfileId}/avatar`
}

/** A profile nobody changed yet still names one stable reference, so its first key lands where
 *  its record will look once one is written. */
function freshRecord(
  now: number,
  hostScopeId: string,
  key: string,
  engine: MercuryEngine
): MercuryProfileRecord {
  return {
    engine,
    model: MERCURY_DEFAULT_MODEL,
    storeGeneration: 0,
    paused: false,
    archivedAt: null,
    consent: null,
    providerFault: null,
    soulAppliedHash: null,
    soulConflictHash: null,
    credentialRef: createHash('sha256')
      .update(`mercury-credential-ref-v1\0${hostScopeId}\0${key}`)
      .digest('hex')
      .slice(0, 32),
    updatedAt: now
  }
}

export class MercuryProfileRegistryUnreadableError extends Error {
  constructor() {
    super("Quirky couldn't read which Mercury profiles this host keeps, so none of them start.")
  }
}

/**
 * The host's Mercury profile records in one private file beside the profile stores. A record exists
 * only once an owner changes something; until then a profile reads as Claude with the defaults. An
 * unreadable file fails closed and is never rewritten over.
 */
export class MercuryProfileRegistry {
  private cache: RegistryFile | null = null
  private readonly listeners = new Set<() => void>()
  private defaultEngine: () => MercuryEngine = () => 'claude'

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now
  ) {}

  /** The engine a profile with no record yet reads as; a migration writes every existing one. */
  setDefaultEngine(engine: () => MercuryEngine): void {
    this.defaultEngine = engine
  }

  /** Whether the host's records can be read now; an unreadable file keeps every profile stopped. */
  readable(): boolean {
    try {
      this.read()
      return true
    } catch {
      return false
    }
  }

  /**
   * Moves an unreadable records file aside, never deleting it, so the host starts over with fresh
   * records under a new host scope: every profile reads as Claude again and each old Mercury store
   * and sealed key stays on disk under the scope it had.
   */
  setAside(): string {
    const kept = `${REGISTRY_FILE}.unreadable-${this.now()}-${randomUUID().slice(0, 8)}`
    renameSync(join(this.root, REGISTRY_FILE), join(this.root, kept))
    this.cache = null
    this.read()
    return kept
  }

  hostScopeId(): string {
    return this.read().hostScopeId
  }

  get(slot: MercuryProfileSlot): MercuryProfileRecord {
    const file = this.read()
    const key = slotKey(slot)
    return (
      file.profiles[key] ?? freshRecord(this.now(), file.hostScopeId, key, this.defaultEngine())
    )
  }

  /** Every recorded profile of one Quirky profile, by its slot. */
  list(quirkyProfileId: string): { slot: MercuryProfileSlot; record: MercuryProfileRecord }[] {
    return Object.entries(this.read().profiles).flatMap(([key, record]) => {
      const [profileId, role, botId] = key.split('/')
      if (profileId !== quirkyProfileId) {
        return []
      }
      const slot: MercuryProfileSlot =
        role === 'bot' && botId
          ? { quirkyProfileId, role: 'bot', botId }
          : { quirkyProfileId, role: 'avatar' }
      return [{ slot, record }]
    })
  }

  /** The Mercury store this slot runs now. Renaming a bot never changes it; a reset does. */
  ref(slot: MercuryProfileSlot): MercuryProfileRef {
    const { storeGeneration } = this.get(slot)
    const base = { executionHostId: this.hostScopeId(), quirkyProfileId: slot.quirkyProfileId }
    const generation = storeGeneration > 0 ? { storeGeneration } : {}
    return slot.role === 'bot'
      ? { ...base, role: 'bot', botId: slot.botId, ...generation }
      : { ...base, role: 'avatar', ...generation }
  }

  update(
    slot: MercuryProfileSlot,
    change: (record: MercuryProfileRecord) => Partial<MercuryProfileRecord>
  ): MercuryProfileRecord {
    const file = this.read()
    const key = slotKey(slot)
    const current =
      file.profiles[key] ?? freshRecord(this.now(), file.hostScopeId, key, this.defaultEngine())
    const patch = change(current)
    const revise =
      slot.role === 'avatar' &&
      ('active' in patch ||
        'saved' in patch ||
        (current.active && ('consent' in patch || 'credentialRef' in patch)))
    const next = recordSchema.parse({
      ...current,
      ...patch,
      updatedAt: this.now(),
      ...(revise ? { connectionRevision: (current.connectionRevision ?? 0) + 1 } : {})
    })
    this.write({ ...file, profiles: { ...file.profiles, [key]: next } })
    return next
  }

  /** A new store and a new credential reference; the old store stays on disk untouched. */
  advanceGeneration(slot: MercuryProfileSlot, fromGeneration: number): MercuryProfileRecord {
    return this.update(slot, (record) => {
      if (record.storeGeneration !== fromGeneration) {
        throw new Error('This profile was already reset; review it again before resetting.')
      }
      return {
        storeGeneration: record.storeGeneration + 1,
        credentialRef: randomBytes(16).toString('hex'),
        active: undefined,
        saved: undefined,
        consent: null,
        providerFault: null,
        soulAppliedHash: null,
        soulConflictHash: null
      }
    })
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private read(): RegistryFile {
    if (this.cache) {
      return this.cache
    }
    let text: string | null
    try {
      text = readFileSync(join(this.root, REGISTRY_FILE), 'utf8')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw new MercuryProfileRegistryUnreadableError()
      }
      text = null
    }
    if (text === null) {
      const created: RegistryFile = {
        version: 1,
        hostScopeId: randomBytes(16).toString('hex'),
        profiles: {}
      }
      this.write(created)
      return created
    }
    const parsed = fileSchema.safeParse(parseJson(text))
    if (!parsed.success) {
      throw new MercuryProfileRegistryUnreadableError()
    }
    this.cache = parsed.data
    return parsed.data
  }

  private write(file: RegistryFile): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const temporary = join(this.root, `.${REGISTRY_FILE}.${randomUUID()}`)
    writeFileSync(temporary, JSON.stringify(file), { mode: 0o600 })
    renameSync(temporary, join(this.root, REGISTRY_FILE))
    this.cache = file
    for (const listener of this.listeners) {
      listener()
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
