import type { Invocation } from '@quirky/plugin-sdk'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { describeScopes } from './approved-projects'
import type { Stores } from './project-stores'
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
  type SearchCall
} from './scoped-command'
import { readableBy } from './paired-text'
import { excerptAround, fold, wordsOf } from './search-text'
import type { ResourceUse, StartedUse } from './store/resource-uses'
import type {
  IndexedResource,
  IndexedText,
  SearchField,
  SearchIndex,
  SearchPlace
} from './store/search-index'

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

/** Text from another collection or link is no reason to find something in this place. */
function textsWithin(resource: IndexedResource, useIds: string[] | null): IndexedText[] {
  return useIds
    ? resource.texts.filter(({ useId }) => useId === null || useIds.includes(useId))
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

/** What the desktop can open. A session or loop stays on the computer that runs it. */
const startedIdFor = (
  { kind: caller }: Pick<Invocation, 'kind'>,
  { kind, id, placeId }: Pick<ResourceUse, 'kind' | 'id' | 'placeId'>
): string => (caller === 'desktop' || kind === 'workstream' ? placeId : id)

/** What was started from each resource on a page. */
export const startedFor = (caller: Invocation, starts: StartedUse[]) =>
  starts.map(({ resourceId, ...use }) => ({
    resourceId,
    kind: use.kind,
    id: startedIdFor(caller, use),
    name: use.name
  }))

const backlinkFor =
  (caller: Invocation, resourceId: string) =>
  ({ kind, id, placeId, name, membershipId, associationId }: ResourceUse) => {
    const link = membershipId ?? associationId
    return {
      /** Nothing links to work that was started from here, so its resource stands in for it. */
      route: routeTo(link ?? resourceId),
      kind,
      /** A worktree is named by its path, so its link stands in for it. */
      id:
        link === null
          ? startedIdFor(caller, { kind, id, placeId })
          : kind === 'worktree'
            ? id
            : placeId,
      name,
      /** Someone put it there. An agent's use that was only observed is never `curated`. */
      basis: 'curated',
      ...(associationId ? { associationId } : {})
    }
  }

type Found = { projectKey: string; resourceId: string; membershipId: string | null }

function describe(
  { projectKey: key, resourceId, membershipId }: Found,
  { stores, project, caller }: { stores: Stores; project: string; caller: Invocation },
  why: { texts: IndexedText[]; words: string[] } | null
) {
  const { source, user } = stores.resources.require(resourceId)
  const uses = stores.uses.list(resourceId, { limit: SHOWN_USES })
  const membership = membershipId ? stores.memberships.require(membershipId) : null
  const nameOfUse = (used: string) =>
    used.startsWith('lnk_')
      ? stores.associations.require(used).target.name
      : stores.collections.require(stores.memberships.require(used).collectionId).name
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
    matches: (why ? matchesOf(caller, why.texts, why.words) : []).map(({ useId, ...match }) => ({
      ...match,
      use: useId && nameOfUse(useId)
    })),
    uses: uses.items.map(backlinkFor(caller, resourceId)),
    useCount: uses.total
  }
}

type Place = { membershipId: string | null; useIds: string[] | null }
const ANYWHERE: Place = { membershipId: null, useIds: null }

/** Which of its uses each found resource was looked for in. */
function placesOf(
  found: IndexedResource[],
  place: SearchPlace | undefined,
  index: SearchIndex,
  storesOf: (projectKey: string) => Stores
): Map<string, Place> {
  const [first] = found
  if (!first || !place || place.kind === 'workspace') {
    return new Map()
  }
  if (place.kind !== 'collection') {
    return new Map(
      [...index.linksTo(place)].map(([id, useIds]) => [id, { membershipId: null, useIds }])
    )
  }
  const ids = found.map((resource) => resource.id)
  return new Map(
    storesOf(first.projectKey)
      .memberships.among(place.id, ids)
      .map(({ resourceId, id }) => [resourceId, { membershipId: id, useIds: [id] }])
  )
}

/** One page of the resources that hold every word, best first. */
export function findSaved(
  { index, projectKeys, storesOf }: Pick<SearchCall<unknown>, 'index' | 'projectKeys' | 'storesOf'>,
  search: { query: string; association?: SearchPlace; limit: number; cursor?: string }
) {
  const words = wordsOf(search.query)
  if (words.length === 0) {
    throw new ReferenceRefusal('invalid_argument')
  }
  const query = fold(search.query)
  const found = index.having(words, search.association ?? null)
  const places = placesOf(found, search.association, index, storesOf)
  const ranked = found
    .flatMap((resource): (Ranked & Place)[] => {
      const place = places.get(resource.id) ?? ANYWHERE
      const rank = rankOf(textsWithin(resource, place.useIds), words, query)
      return rank === null ? [] : [{ rank, resource, ...place }]
    })
    .toSorted(compare)
  const digest = createHash('sha256')
    .update(JSON.stringify([words, query, projectKeys, search.association ?? null]))
    .digest('hex')
    .slice(0, 16)
  const after = search.cursor ? readCursor(search.cursor, digest) : null
  const rest = after ? ranked.filter((one) => compare(one, after) > 0) : ranked
  const shown = rest.slice(0, search.limit)
  const last = rest.length > search.limit ? shown.at(-1) : undefined
  return {
    items: shown.map((one) => ({ ...one, words })),
    total: ranked.length,
    nextCursor: last
      ? Buffer.from(
          JSON.stringify([last.rank, last.resource.createdAt, last.resource.id, digest])
        ).toString('base64url')
      : null
  }
}

/** The saved text that holds each searched word, most telling first. */
export function matchesOf(caller: Invocation, texts: IndexedText[], words: string[]) {
  const reasons = new Map<IndexedText, string>()
  for (const word of words) {
    const text = texts
      .toSorted((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field))
      .find(({ folded }) => folded.includes(word))
    if (text && !reasons.has(text)) {
      reasons.set(text, word)
    }
  }
  return [...reasons].slice(0, MAX_MATCHES).map(([{ field, text, useId }, word]) => ({
    field,
    excerpt: excerptAround(readableBy(caller, text), word),
    useId
  }))
}

export const searchCommands: Readonly<Record<string, Command>> = {
  /** The only query across projects. It reads saved text, never what a resource points to. */
  'resources.search': searchCommand(
    searchInput,
    ({ input, catalog, caller, index, projectKeys, storesOf }) => {
      const labels = new Map(
        scopeOptions(describeScopes(catalog, new Set(projectKeys)), (kind) => kind).map(
          ({ key, text }) => [key, text]
        )
      )
      const placeOf = (key: string) => ({
        stores: storesOf(key),
        project: labels.get(key) ?? '',
        caller
      })
      const route = readRoute(input.query)
      if (route) {
        const place = index.resolve(route)
        const items = place ? [describe(place, placeOf(place.projectKey), null)] : []
        return { items, total: items.length, nextCursor: null }
      }
      const { items, total, nextCursor } = findSaved({ index, projectKeys, storesOf }, input)
      return {
        items: items.map(({ resource, membershipId, useIds, words }) =>
          describe(
            { projectKey: resource.projectKey, resourceId: resource.id, membershipId },
            placeOf(resource.projectKey),
            { texts: textsWithin(resource, useIds), words }
          )
        ),
        total,
        nextCursor
      }
    }
  ),
  /** Every use of one resource that the caller can see, in an order that edits don't change. */
  'resources.backlinks': readCommand(backlinksInput, ({ resources, uses, input, caller }) => {
    resources.require(input.id)
    const { items, total, nextCursor } = uses.list(input.id, input)
    return { items: items.map(backlinkFor(caller, input.id)), total, nextCursor }
  })
}
