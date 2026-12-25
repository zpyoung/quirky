import { z } from 'zod'
import {
  DEFAULT_LAYOUT,
  homeLayoutSchema,
  homeNoteSchema,
  shelfSchema,
  usualShelf,
  type HomeLayout,
  type HomeNote,
  type Pin,
  type PinOrder,
  type Shelf
} from '../project-home'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST, type ResourceEntry } from '../resource-entry'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import { readEntry } from './resource-store'
import type { StoreScope } from './resources-db'
import { checkRevision } from './revision-conflict'

const homeRow = z.object({
  last_outcome: z.string().nullable(),
  next_step: z.string().nullable(),
  note_revision: z.number(),
  note_edited_at: z.number().nullable(),
  pins_revision: z.number(),
  layout_json: z.string().nullable()
})
const pinRow = z.object({ pin_position: z.number(), pin_shelf: shelfSchema.nullable() })

function readPin(row: unknown): Pin & { position: number } {
  const { pin_position: position, pin_shelf: shelf } = pinRow.parse(row)
  const entry = readEntry(row)
  return { entry, shelf: shelf ?? usualShelf(entry), position }
}

/** What one project or folder keeps on its home. It names no workspace, so none can take it along. */
export class HomeStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  private row(): z.infer<typeof homeRow> | null {
    const row = this.scope.db
      .prepare('SELECT * FROM homes WHERE host_id = ? AND project_key = ?')
      .get(OWNING_HOST, this.scope.projectKey)
    return row ? homeRow.parse(row) : null
  }

  private create(): void {
    this.scope.db
      .prepare('INSERT INTO homes(host_id, project_key) VALUES (?, ?) ON CONFLICT DO NOTHING')
      .run(OWNING_HOST, this.scope.projectKey)
  }

  note(): HomeNote {
    const row = this.row()
    return homeNoteSchema.parse({
      lastOutcome: row?.last_outcome ?? null,
      nextStep: row?.next_step ?? null,
      revision: row?.note_revision ?? 1,
      editedAt: row?.note_edited_at ?? null
    })
  }

  writeNote(expectedRevision: number, note: Pick<HomeNote, 'lastOutcome' | 'nextStep'>): void {
    checkRevision(this.note(), expectedRevision)
    this.create()
    this.scope.db
      .prepare(
        `UPDATE homes SET last_outcome = ?, next_step = ?, note_revision = note_revision + 1,
           note_edited_at = ? WHERE host_id = ? AND project_key = ?`
      )
      .run(note.lastOutcome, note.nextStep, this.scope.now(), OWNING_HOST, this.scope.projectKey)
  }

  layout(): HomeLayout {
    const stored = this.row()?.layout_json
    return stored ? homeLayoutSchema.parse(JSON.parse(stored)) : DEFAULT_LAYOUT
  }

  writeLayout(layout: HomeLayout): void {
    this.create()
    this.scope.db
      .prepare('UPDATE homes SET layout_json = ? WHERE host_id = ? AND project_key = ?')
      .run(JSON.stringify(layout), OWNING_HOST, this.scope.projectKey)
  }

  order(): PinOrder {
    return { revision: this.row()?.pins_revision ?? 1 }
  }

  /** The cursor names the order's revision, so a page can't skip or repeat after a move. */
  pins(input: { limit: number; cursor?: string }): {
    items: Pin[]
    total: number
    nextCursor: string | null
  } {
    const { revision } = this.order()
    const [read, position] = input.cursor ? readPageCursor(input.cursor) : [revision, -1]
    if (read !== revision) {
      throw new ReferenceRefusal('invalid_cursor')
    }
    const { db, projectKey } = this.scope
    const found = db
      .prepare(
        `SELECT * FROM resources WHERE host_id = ? AND project_key = ? AND pin_position > ?
         ORDER BY pin_position LIMIT ?`
      )
      .all(OWNING_HOST, projectKey, position, input.limit + 1)
      .map(readPin)
    const total = db
      .prepare(
        `SELECT COUNT(*) AS total FROM resources
         WHERE host_id = ? AND project_key = ? AND pin_position IS NOT NULL`
      )
      .get(OWNING_HOST, projectKey)
    const shown = found.slice(0, input.limit)
    const last = found.length > input.limit ? shown.at(-1) : null
    return {
      items: shown.map(({ entry, shelf }) => ({ entry, shelf })),
      total: z.object({ total: z.number() }).parse(total).total,
      nextCursor: last ? writePageCursor([revision, last.position, last.entry.id]) : null
    }
  }

  /** Null when it isn't pinned. */
  shelfOf({ id, pinnedAt }: ResourceEntry): Shelf | null {
    return pinnedAt === null
      ? null
      : readPin(
          this.scope.db
            .prepare('SELECT * FROM resources WHERE host_id = ? AND project_key = ? AND id = ?')
            .get(OWNING_HOST, this.scope.projectKey, id)
        ).shelf
  }

  /** The end of the list, so pinning never disturbs an order someone chose. */
  pin(resourceId: string): void {
    const { db, projectKey } = this.scope
    const place = [OWNING_HOST, projectKey]
    const { changes } = db
      .prepare(
        `UPDATE resources SET pin_position = (
           SELECT COALESCE(MAX(pin_position), -1) + 1 FROM resources
           WHERE host_id = ? AND project_key = ?)
         WHERE host_id = ? AND project_key = ? AND id = ? AND pin_position IS NULL`
      )
      .run(...place, ...place, resourceId)
    if (changes > 0) {
      this.touchPins()
    }
  }

  unpin(resourceId: string): void {
    const { changes } = this.scope.db
      .prepare(
        `UPDATE resources SET pin_position = NULL, pin_shelf = NULL
         WHERE host_id = ? AND project_key = ? AND id = ? AND pin_position IS NOT NULL`
      )
      .run(OWNING_HOST, this.scope.projectKey, resourceId)
    if (changes > 0) {
      this.touchPins()
    }
  }

  /** Puts a pin on another shelf, after another pin or first when `after` is null, or both. */
  arrange(
    resourceId: string,
    expectedRevision: number,
    { shelf, after }: { shelf?: Shelf; after?: string | null }
  ): void {
    checkRevision(this.order(), expectedRevision)
    const { db, projectKey } = this.scope
    const pinned = db
      .prepare(
        `SELECT id FROM resources
         WHERE host_id = ? AND project_key = ? AND pin_position IS NOT NULL ORDER BY pin_position`
      )
      .all(OWNING_HOST, projectKey)
      .map((row) => z.string().parse(row.id))
    const others = pinned.filter((id) => id !== resourceId)
    const index = typeof after === 'string' ? others.indexOf(after) : -1
    if (others.length === pinned.length || (typeof after === 'string' && index === -1)) {
      throw new ReferenceRefusal('not_found')
    }
    if (shelf) {
      db.prepare(
        'UPDATE resources SET pin_shelf = ? WHERE host_id = ? AND project_key = ? AND id = ?'
      ).run(shelf, OWNING_HOST, projectKey, resourceId)
    }
    if (after !== undefined) {
      const place = db.prepare(
        'UPDATE resources SET pin_position = ? WHERE host_id = ? AND project_key = ? AND id = ?'
      )
      for (const [position, id] of others.toSpliced(index + 1, 0, resourceId).entries()) {
        place.run(position, OWNING_HOST, projectKey, id)
      }
    }
    this.touchPins()
  }

  private touchPins(): void {
    this.create()
    this.scope.db
      .prepare(
        `UPDATE homes SET pins_revision = pins_revision + 1
         WHERE host_id = ? AND project_key = ?`
      )
      .run(OWNING_HOST, this.scope.projectKey)
  }
}
