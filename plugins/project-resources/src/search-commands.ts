import { createHash } from 'node:crypto'
import { z } from 'zod'
import { describeScopes } from './approved-projects'
import type { Placement } from './collection'
import { ReferenceRefusal } from './reference-refusal'
import { readRoute, routeTo } from './resource-route'
import { scopeOptions } from './scope-options'
import {
  id,
  pageInput,
  projectKey,
  readCommand,
  searchCommand,
  type Command,
  type Stores
} from './scoped-command'
import { excerptAround, fold, wordsOf } from './search-text'
import type { Association, IndexedResource, IndexedText, SearchField } from './store/search-index'

const MAX_RESULTS = 50
const MAX_MATCHES = 3
const SHOWN_USES = 3
const FIELD_ORDER: SearchField[] = ['name', 'address', 'use', 'note', 'text']

const searchInput = z.strictObject({
  /** Words that must all be there, or one copied link. */
  query: z.string().trim().min(1).max(200),
  /** Leaves out every other project. One the caller can't read is ignored. */
  projectKeys: z.array(projectKey).min(1).max(256).optional(),
  association: z
    .strictObject({
      kind: z.string().regex(/^[a-z][a-z-]{0,39}$/),
      id: z.string().min(1).max(4110)
    })
    .optional(),
  limit: z.int().min(1).max(MAX_RESULTS).default(MAX_RESULTS),
  cursor: pageInput.cursor
})
const backlinksInput = z.strictObject({ projectKey, id, ...pageInput })

const positionSchema = z.tuple([
  z.int().nonnegative(),
  z.int().nonnegative(),
  z.string().max(100),
  z.string().regex(/^[0-9a-f]{16}$/)
])
type Ranked = { rank: number; resource: IndexedResource }

/** Best rank first, then the newest. The ID settles every tie, so pages can't overlap. */
function compare(a: Ranked, b: Ranked): number {
  return (
    a.rank - b.rank ||
    b.resource.createdAt - a.resource.createdAt ||
    (a.resource.id < b.resource.id ? 1 : a.resource.id > b.resource.id ? -1 : 0)
  )
}

function readCursor(cursor: string, digest: string): Ranked {
  try {
    const [rank, createdAt, resourceId, of] = positionSchema.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    )
    if (of === digest) {
      return { rank, resource: { projectKey: '', id: resourceId, createdAt, texts: [] } }
    }
  } catch {
    // Answered below, like a cursor of another search.
  }
  throw new ReferenceRefusal('invalid_cursor')
}

/** Text from another collection is no reason to find something in this one. */
function textsWithin(resource: IndexedResource, membershipId: string | null): IndexedText[] {
  return membershipId
    ? resource.texts.filter((text) => [null, membershipId].includes(text.membershipId))
    : resource.texts
}

/** Null when a word is missing. Lower is better: the exact name, then names, addresses and uses. */
function rankOf(texts: IndexedText[], words: string[], query: string): number | null {
  const holds = (fields: SearchField[]) =>
    words.every((word) =>
      texts.some(({ field, folded }) => fields.includes(field) && folded.includes(word))
    )
  const names = texts.filter(({ field }) => field === 'name')
  if (names.some(({ folded }) => folded === query)) {
    return 0
  }
  if (names.some(({ folded }) => folded.startsWith(query))) {
    return 1
  }
  const place = FIELD_ORDER.findIndex((_field, index) => holds(FIELD_ORDER.slice(0, index + 1)))
  return place === -1 ? null : place + 2
}

const backlink = ({ membershipId, collectionId, collectionName }: Placement) => ({
  route: routeTo(membershipId),
  kind: 'collection',
  id: collectionId,
  name: collectionName,
  /** Someone put it there. An agent's use that was only observed is never `curated`. */
  basis: 'curated'
})

type Found = { projectKey: string; resourceId: string; membershipId: string | null }

function describe(
  { projectKey: key, resourceId, membershipId }: Found,
  { stores, project }: { stores: Stores; project: string },
  why: { texts: IndexedText[]; words: string[] } | null
) {
  const { source, user } = stores.resources.require(resourceId)
  const uses = stores.memberships.uses(resourceId, { limit: SHOWN_USES })
  const membership = membershipId ? stores.memberships.require(membershipId) : null
  const nameOfUse = (used: string) =>
    stores.collections.require(stores.memberships.require(used).collectionId).name
  const reasons = new Map<IndexedText, string>()
  for (const word of why?.words ?? []) {
    const text = why?.texts
      .toSorted((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field))
      .find(({ folded }) => folded.includes(word))
    if (text && !reasons.has(text)) {
      reasons.set(text, word)
    }
  }
  return {
    route: routeTo(membershipId ?? resourceId),
    projectKey: key,
    project,
    id: resourceId,
    title: membership?.label ?? user.label ?? source.name,
    source: {
      kind: source.kind,
      ...('itemType' in source ? { itemType: source.itemType } : {}),
      ...('item' in source && source.item ? { item: source.item } : {})
    },
    /** The collection it opens in, or null for the project's whole list. */
    collectionId: membership?.collectionId ?? null,
    matches: [...reasons]
      .slice(0, MAX_MATCHES)
      .map(([{ field, text, membershipId: used }, word]) => ({
        field,
        excerpt: excerptAround(text, word),
        use: used && nameOfUse(used)
      })),
    uses: uses.items.map(backlink),
    useCount: uses.total
  }
}

/** Where each found resource is in the searched collection, which is in one project only. */
function membersOf(
  found: IndexedResource[],
  association: Association | undefined,
  storesOf: (projectKey: string) => Stores
): Map<string, string> {
  const [first] = found
  if (!first || association?.kind !== 'collection') {
    return new Map()
  }
  const ids = found.map((resource) => resource.id)
  return new Map(
    storesOf(first.projectKey)
      .memberships.among(association.id, ids)
      .map((membership) => [membership.resourceId, membership.id])
  )
}

export const searchCommands: Readonly<Record<string, Command>> = {
  /** The only query across projects. It reads saved text, never what a resource points to. */
  'resources.search': searchCommand(
    searchInput,
    ({ input, catalog, index, projectKeys, storesOf }) => {
      const labels = new Map(
        scopeOptions(describeScopes(catalog, new Set(projectKeys)), (kind) => kind).map(
          ({ key, text }) => [key, text]
        )
      )
      const placeOf = (key: string) => ({ stores: storesOf(key), project: labels.get(key) ?? '' })
      const route = readRoute(input.query)
      if (route) {
        const place = index.resolve(route)
        const items = place ? [describe(place, placeOf(place.projectKey), null)] : []
        return { items, total: items.length, nextCursor: null }
      }
      const words = wordsOf(input.query)
      if (words.length === 0) {
        throw new ReferenceRefusal('invalid_argument')
      }
      const query = fold(input.query)
      const found = index.having(words, input.association ?? null)
      const members = membersOf(found, input.association, storesOf)
      const ranked = found
        .flatMap((resource): (Ranked & { membershipId: string | null })[] => {
          const membershipId = members.get(resource.id) ?? null
          const rank = rankOf(textsWithin(resource, membershipId), words, query)
          return rank === null ? [] : [{ rank, resource, membershipId }]
        })
        .toSorted(compare)
      const digest = createHash('sha256')
        .update(JSON.stringify([words, query, projectKeys, input.association ?? null]))
        .digest('hex')
        .slice(0, 16)
      const after = input.cursor ? readCursor(input.cursor, digest) : null
      const rest = after ? ranked.filter((one) => compare(one, after) > 0) : ranked
      const shown = rest.slice(0, input.limit)
      const last = rest.length > input.limit ? shown.at(-1) : undefined
      return {
        items: shown.map(({ resource, membershipId }) =>
          describe(
            { projectKey: resource.projectKey, resourceId: resource.id, membershipId },
            placeOf(resource.projectKey),
            { texts: textsWithin(resource, membershipId), words }
          )
        ),
        total: ranked.length,
        nextCursor: last
          ? Buffer.from(
              JSON.stringify([last.rank, last.resource.createdAt, last.resource.id, digest])
            ).toString('base64url')
          : null
      }
    }
  ),
  /** Every use of one resource that the caller can see, in an order that edits don't change. */
  'resources.backlinks': readCommand(backlinksInput, ({ resources, memberships, input }) => {
    resources.require(input.id)
    const { items, total, nextCursor } = memberships.uses(input.id, input)
    return { items: items.map(backlink), total, nextCursor }
  })
}
