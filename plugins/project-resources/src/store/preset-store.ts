import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST } from '../resource-entry'
import { presetDefinitionSchema, type Preset } from '../workspace-preset'
import type { PresetSlotStore } from './preset-slot-store'
import type { StoreScope } from './resources-db'
import { checkRevision } from './revision-conflict'

const MAX_PRESETS = 50

const rowSchema = z.object({
  id: z.string(),
  name: z.string(),
  definition: z.string(),
  revision: z.number(),
  createdAt: z.number(),
  updatedAt: z.number()
})

function readPreset(row: unknown): Preset {
  const { definition, ...preset } = rowSchema.parse(row)
  return { ...preset, definition: presetDefinitionSchema.parse(JSON.parse(definition)) }
}

const SELECT = `SELECT id, name, definition, revision, created_at AS createdAt,
  updated_at AS updatedAt FROM presets WHERE host_id = ? AND project_key = ?`

type Fields = Pick<Preset, 'name' | 'definition'>

export class PresetStore {
  private readonly scope: StoreScope
  private readonly slots: PresetSlotStore

  constructor(scope: StoreScope, slots: PresetSlotStore) {
    this.scope = scope
    this.slots = slots
  }

  list(): Preset[] {
    return this.scope.db
      .prepare(`${SELECT} ORDER BY created_at, id`)
      .all(OWNING_HOST, this.scope.projectKey)
      .map(readPreset)
  }

  find(id: string): Preset | null {
    const row = this.scope.db
      .prepare(`${SELECT} AND id = ?`)
      .get(OWNING_HOST, this.scope.projectKey, id)
    return row ? readPreset(row) : null
  }

  requireRevision(id: string, expectedRevision: number): Preset {
    const preset = this.find(id)
    if (!preset) {
      throw new ReferenceRefusal('not_found')
    }
    return checkRevision(preset, expectedRevision)
  }

  create({ name, definition }: Fields): string {
    if (this.list().length >= MAX_PRESETS) {
      throw new ReferenceRefusal('limit_reached')
    }
    const id = `pst_${randomUUID()}`
    const at = this.scope.now()
    this.scope.db
      .prepare(
        `INSERT INTO presets(host_id, project_key, id, name, definition, revision, created_at,
           updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(OWNING_HOST, this.scope.projectKey, id, name, JSON.stringify(definition), at, at)
    this.slots.tidy()
    return id
  }

  update(id: string, expectedRevision: number, { name, definition }: Fields): void {
    this.requireRevision(id, expectedRevision)
    this.scope.db
      .prepare(
        `UPDATE presets SET name = ?, definition = ?, revision = revision + 1, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(
        name,
        JSON.stringify(definition),
        this.scope.now(),
        OWNING_HOST,
        this.scope.projectKey,
        id
      )
    this.slots.tidy()
  }

  /** Its runs go with it. What it opened stays open, and its slots stay for a while. */
  remove(id: string, expectedRevision: number): void {
    this.requireRevision(id, expectedRevision)
    this.scope.db
      .prepare('DELETE FROM presets WHERE host_id = ? AND project_key = ? AND id = ?')
      .run(OWNING_HOST, this.scope.projectKey, id)
    this.slots.keepAfter(id)
    this.slots.tidy()
  }
}
