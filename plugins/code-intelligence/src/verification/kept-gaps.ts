import { randomUUID } from 'node:crypto'
import { digestOf } from '../content-digest'
import type { PinnedIndex } from '../flow/pinned-index'
import { MAPPING_LIMITS } from '../mapping/mapping-contract'
import { PAGE_BYTES } from '../mapping/objective-page'
import type { IndexStore } from '../store/index-store'
import type { CitedChange, GapRow, GapsAnswer, RequirementProof } from './verification-contract'

const KEPT_MS = 60_000
const MAX_KEPT = 4

type PageFields = 'requirements' | 'obligations' | 'changes' | 'cursor'

/** Everything one question found, of which each page shows a part. */
export type JoinedGaps = {
  /** Names the question, so that a cursor can't lead to the answer of another one. */
  question: string
  head: Omit<GapsAnswer, PageFields>
  rows: GapRow[]
  proofs: ReadonlyMap<string, RequirementProof>
  changes: ReadonlyMap<string, CitedChange>
  /** What it was read from, which has to be there still when a page is handed out. */
  indexes: PinnedIndex[]
}

/**
 * Answers whose next pages somebody can still ask for, because reading them again hashes the whole
 * workspace. They hold no authority: whoever hands out a page checks the grant first.
 */
class KeptGaps {
  private readonly kept = new Map<string, { joined: JoinedGaps; until: number }>()

  keep(joined: JoinedGaps): string {
    const id = digestOf([joined.question, randomUUID()])
    this.kept.set(id, { joined, until: Date.now() + KEPT_MS })
    setTimeout(() => this.kept.delete(id), KEPT_MS).unref()
    const [oldest] = this.kept.keys()
    if (this.kept.size > MAX_KEPT && oldest !== undefined) {
      this.kept.delete(oldest)
    }
    return id
  }

  read(id: string): JoinedGaps | null {
    const found = this.kept.get(id)
    // A timer runs late after the computer slept.
    return found && found.until > Date.now() ? found.joined : null
  }
}

const keptAnswers = new WeakMap<IndexStore, KeptGaps>()

export function keptGaps(store: IndexStore): KeptGaps {
  const known = keptAnswers.get(store) ?? new KeptGaps()
  keptAnswers.set(store, known)
  return known
}

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))

/** One row can be longer than a page, and its links are what makes it so. */
function fitting(row: GapRow): GapRow {
  let { links, linksOmitted } = row
  while (links.length > 1 && bytesOf(links) > PAGE_BYTES / 2) {
    links = links.slice(0, -1)
    linksOmitted += 1
  }
  return { ...row, links, linksOmitted }
}

/** The rows after `last` with the proofs and changes they name, or null when that row is gone. */
export function pageOfGaps(
  { head, rows, proofs, changes }: JoinedGaps,
  last?: string
): { page: Omit<GapsAnswer, 'cursor'>; last: string | null } | null {
  const from = last === undefined ? 0 : rows.findIndex(({ id }) => id === last) + 1
  if (last !== undefined && from === 0) {
    return null
  }
  const page: Omit<GapsAnswer, 'cursor'> = {
    ...head,
    requirements: {},
    obligations: [],
    changes: {}
  }
  let size = 0
  for (const row of rows.slice(from, from + MAPPING_LIMITS.page).map(fitting)) {
    const proof = proofs.get(row.requirementId)
    const own = {
      requirements: proof ? { [row.requirementId]: proof } : {},
      changes: Object.fromEntries(
        [...row.changeIds, ...row.unresolvedChangeIds].flatMap((id) => {
          const change = changes.get(id)
          return change && !Object.hasOwn(page.changes, id) ? [[id, change]] : []
        })
      )
    }
    size += bytesOf([row, own])
    if (size > PAGE_BYTES && page.obligations.length > 0) {
      break
    }
    page.obligations.push(row)
    Object.assign(page.requirements, own.requirements)
    Object.assign(page.changes, own.changes)
  }
  const end = from + page.obligations.length
  return { page, last: end < rows.length ? rows[end - 1]!.id : null }
}
