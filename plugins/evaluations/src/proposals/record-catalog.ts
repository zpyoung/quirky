import { z } from 'zod'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'

/** The store lists only open states, so each kind keeps a list of all its records here. */
export type RecordCatalog<T extends { id: string }> = { name: string; entry: z.ZodType<T> }

export const pageQuerySchema = z.strictObject({
  /** The last ID of the page before. Records are only ever added, so a page never shifts. */
  cursor: z.string().max(128).nullable().default(null),
  limit: z.number().int().min(1).max(50).default(25)
})

type PageQuery = z.infer<typeof pageQuerySchema>
export type Page<T> = { items: T[]; matching: number; nextCursor: string | null }

export const catalogKey = (projectKey: string, name: string): StateKey => ({
  projectKey,
  kind: 'catalog',
  stateId: name
})

/** Oldest first. */
export function catalogEntries<T extends { id: string }>(
  records: EvaluationRecords,
  projectKey: string,
  { name, entry }: RecordCatalog<T>
): T[] {
  const stored = records.state(catalogKey(projectKey, name))
  return stored === null ? [] : z.array(entry).parse(stored.state)
}

/** Call it in the transaction that saves the record itself. */
export function putCatalogEntry<T extends { id: string }>(
  records: EvaluationRecords,
  projectKey: string,
  catalog: RecordCatalog<T>,
  entry: T,
  at: number
): void {
  const key = catalogKey(projectKey, catalog.name)
  const entries = catalogEntries(records, projectKey, catalog)
  const isKnown = entries.some(({ id }) => id === entry.id)
  const state = isKnown
    ? entries.map((earlier) => (earlier.id === entry.id ? entry : earlier))
    : [...entries, entry]
  const stored = records.state(key)
  if (stored === null) {
    records.openState(key, { documentDigest: null, state, at })
  } else {
    records.saveState(key, stored.revision, { state, isOpen: true, at })
  }
}

/** Newest first. `isMatch` may change between two pages, so the cursor is found before it applies. */
export function pageOf<T extends { id: string }>(
  entries: readonly T[],
  { cursor, limit }: PageQuery,
  isMatch: (entry: T) => boolean = () => true
): Page<T> {
  const newest = entries.toReversed()
  const start = cursor === null ? 0 : newest.findIndex(({ id }) => id === cursor) + 1
  if (cursor !== null && start === 0) {
    throw new Error('cursor_unknown')
  }
  const rest = newest.slice(start).filter(isMatch)
  const items = rest.slice(0, limit)
  return {
    items,
    matching: newest.filter(isMatch).length,
    nextCursor: rest.length > limit ? (items.at(-1)?.id ?? null) : null
  }
}
