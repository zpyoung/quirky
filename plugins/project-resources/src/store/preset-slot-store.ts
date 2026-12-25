import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { OWNING_HOST } from '../resource-entry'
import type { StoreScope } from './resources-db'

const KEPT_AFTER_DELETE_MS = 30 * 24 * 60 * 60 * 1000

const slotSchema = z.object({
  stepId: z.string(),
  /** `held` was answered. The others still have to be found, or asked for again by the same name. */
  state: z.enum(['sending', 'unknown', 'held']),
  /** Names one tab, page or shell to the host. */
  operationId: z.string().nullable(),
  /** The start of an agent, which has its own status. */
  startId: z.string().nullable(),
  /** Of the resource that was asked for. Null for a terminal and an agent. */
  bindingRevision: z.number().nullable(),
  /** When this operation or start was first sent. */
  sentAt: z.number(),
  updatedAt: z.number()
})
export type PresetSlot = z.infer<typeof slotSchema>
export type PresetPlace = { presetId: string; workspaceKey: string }

const WHERE = `host_id = ? AND project_key = ? AND preset_id = ? AND workspace_key = ?`

/** One operation or start for each step in each workspace, whichever run asked for it. */
export class PresetSlotStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  private keysOf({ presetId, workspaceKey }: PresetPlace): [string, string, string, string] {
    return [OWNING_HOST, this.scope.projectKey, presetId, workspaceKey]
  }

  /** By the ID of their step. */
  of(place: PresetPlace): Map<string, PresetSlot> {
    const slots = this.scope.db
      .prepare(
        `SELECT step_id AS stepId, state, operation_id AS operationId, start_id AS startId,
           binding_revision AS bindingRevision, sent_at AS sentAt, updated_at AS updatedAt
         FROM preset_slots WHERE ${WHERE}`
      )
      .all(...this.keysOf(place))
      .map((row) => slotSchema.parse({ ...row }))
    return new Map(slots.map((slot) => [slot.stepId, slot]))
  }

  /** In every workspace, for someone who is about to delete the preset. */
  ofPreset(presetId: string): { workspaceKey: string; slots: Map<string, PresetSlot> }[] {
    return this.scope.db
      .prepare(
        `SELECT DISTINCT workspace_key AS workspaceKey FROM preset_slots
         WHERE host_id = ? AND project_key = ? AND preset_id = ? ORDER BY workspace_key`
      )
      .all(OWNING_HOST, this.scope.projectKey, presetId)
      .map((row) => {
        const workspaceKey = z.string().parse(row.workspaceKey)
        return { workspaceKey, slots: this.of({ presetId, workspaceKey }) }
      })
  }

  /**
   * Names the tab, page or shell that is about to be asked for, before anyone is asked. Null when
   * the slot isn't as the caller read it any more, and then nothing may be sent.
   */
  claim(
    place: PresetPlace,
    stepId: string,
    seen: PresetSlot | null,
    {
      bindingRevision,
      repeat
    }: {
      bindingRevision: number | null
      /** Asks for the same one again. A resource that points elsewhere now always gets a new one. */
      repeat: boolean
    }
  ): PresetSlot | null {
    const now = this.scope.now()
    const operation = {
      state: 'sending',
      startId: null,
      bindingRevision,
      updatedAt: now,
      stepId
    } as const
    return this.fill(
      place,
      seen,
      repeat && seen?.operationId && seen.bindingRevision === bindingRevision
        ? // The age of an operation counts from when it could first have arrived.
          { ...operation, operationId: seen.operationId, sentAt: seen.sentAt }
        : { ...operation, operationId: `preset:${randomUUID()}`, sentAt: now }
    )
  }

  /** The same for an agent. The start says what became of it, so the slot itself is settled. */
  claimForStart(
    place: PresetPlace,
    stepId: string,
    seen: PresetSlot | null,
    startId: string
  ): PresetSlot | null {
    const now = this.scope.now()
    return this.fill(place, seen, {
      stepId,
      state: 'held',
      operationId: null,
      startId,
      bindingRevision: null,
      sentAt: seen?.startId === startId ? seen.sentAt : now,
      updatedAt: now
    })
  }

  /** False when another run has moved it on already. */
  settle(place: PresetPlace, slot: PresetSlot, state: 'unknown' | 'held'): boolean {
    return this.replace(place, slot, { ...slot, state, updatedAt: this.scope.now() })
  }

  /** The host answered that it opened nothing, so the slot is again what it was before. */
  putBack(place: PresetPlace, claimed: PresetSlot, before: PresetSlot | null): boolean {
    if (before) {
      return this.replace(place, claimed, before)
    }
    const { changes } = this.scope.db
      .prepare(
        `DELETE FROM preset_slots WHERE ${WHERE} AND step_id = ? AND state = ?
           AND operation_id IS ? AND start_id IS ?`
      )
      .run(
        ...this.keysOf(place),
        claimed.stepId,
        claimed.state,
        claimed.operationId,
        claimed.startId
      )
    return Number(changes) === 1
  }

  /** Keeps the slots of a preset that was just deleted for as long as `tidy` allows. */
  keepAfter(presetId: string): void {
    this.scope.db
      .prepare(
        `UPDATE preset_slots SET updated_at = ?
         WHERE host_id = ? AND project_key = ? AND preset_id = ?`
      )
      .run(this.scope.now(), OWNING_HOST, this.scope.projectKey, presetId)
  }

  /** Forgets the slots of presets that were deleted long ago. */
  tidy(): void {
    const { db, projectKey, now } = this.scope
    db.prepare(
      `DELETE FROM preset_slots
       WHERE host_id = ?1 AND project_key = ?2 AND updated_at < ?3 AND preset_id NOT IN (
         SELECT id FROM presets WHERE host_id = ?1 AND project_key = ?2)`
    ).run(OWNING_HOST, projectKey, now() - KEPT_AFTER_DELETE_MS)
  }

  private fill(place: PresetPlace, seen: PresetSlot | null, next: PresetSlot): PresetSlot | null {
    if (seen) {
      return this.replace(place, seen, next) ? next : null
    }
    const { changes } = this.scope.db
      .prepare(
        `INSERT INTO preset_slots(host_id, project_key, preset_id, workspace_key, step_id, state,
           operation_id, start_id, binding_revision, sent_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
      )
      .run(
        ...this.keysOf(place),
        next.stepId,
        next.state,
        next.operationId,
        next.startId,
        next.bindingRevision,
        next.sentAt,
        next.updatedAt
      )
    return Number(changes) === 1 ? next : null
  }

  private replace(place: PresetPlace, seen: PresetSlot, next: PresetSlot): boolean {
    const { changes } = this.scope.db
      .prepare(
        `UPDATE preset_slots SET state = ?, operation_id = ?, start_id = ?, binding_revision = ?,
           sent_at = ?, updated_at = ?
         WHERE ${WHERE} AND step_id = ? AND state = ? AND operation_id IS ? AND start_id IS ?`
      )
      .run(
        next.state,
        next.operationId,
        next.startId,
        next.bindingRevision,
        next.sentAt,
        next.updatedAt,
        ...this.keysOf(place),
        seen.stepId,
        seen.state,
        seen.operationId,
        seen.startId
      )
    return Number(changes) === 1
  }
}
