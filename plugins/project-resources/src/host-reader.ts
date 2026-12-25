import { z } from 'zod'
import { describeScopes } from './approved-projects'
import { readableBy } from './paired-text'
import type { ResourceEntry } from './resource-entry'
import { readRoute, routeTo } from './resource-route'
import { hostRead, id, pageInput, type Command, type HostReadCall } from './scoped-command'
import { findSaved, matchesOf } from './search-commands'
import { excerptAround } from './search-text'
import { healthForReader } from './source-health'
import type { ResourceUse } from './store/resource-uses'
import { healthOfEntries } from './visible-entry'

/** An answer can hold 64 KB. These many of the longest rows still fit. */
const MAX_SUMMARIES = 12
const MAX_USES = 20
const SHOWN_USES = 3

const summariesInput = z.strictObject({
  /** Words that must all be there, or one copied link. Empty lists everything. */
  query: z.string().trim().max(200).default(''),
  limit: z.int().min(1).max(MAX_SUMMARIES).default(MAX_SUMMARIES),
  cursor: pageInput.cursor
})
const detailInput = z.strictObject({ id, cursor: pageInput.cursor })

type Call = HostReadCall<unknown>

const clipped = (call: Call, text: string) => excerptAround(readableBy(call.caller, text), '')

/** Only the owning computer can open what isn't on the web or saved as text. */
function opensAs({ source }: ResourceEntry): 'web' | 'text' | 'desktop' {
  return 'url' in source ? 'web' : source.kind === 'snippet' ? 'text' : 'desktop'
}

const nameUse = (call: Call, { kind, name }: ResourceUse) => ({ kind, name: clipped(call, name) })

function describeUse(call: Call, use: ResourceUse) {
  const purpose = use.membershipId ? call.memberships.require(use.membershipId).purpose : null
  return { ...nameUse(call, use), purpose: purpose && clipped(call, purpose) }
}

function summaryOf(call: Call, entry: ResourceEntry) {
  const { source, user } = entry
  const [health] = healthOfEntries(call, [entry]).map(healthForReader)
  return {
    id: entry.id,
    route: routeTo(entry.id),
    title: user.label ?? source.name,
    source: {
      kind: source.kind,
      ...('itemType' in source ? { itemType: source.itemType } : {}),
      ...('item' in source && source.item ? { item: source.item } : {})
    },
    /** The part of the project home that shows it, or null when it isn't pinned. */
    shelf: call.home.shelfOf(entry),
    health,
    opens: opensAs(entry)
  }
}

const textOf = ({ source, excerpt, guidance }: ResourceEntry) =>
  guidance?.description ?? excerpt ?? (source.kind === 'snippet' ? source.text : null)

function listed(call: Call, entry: ResourceEntry, match: string | null) {
  const uses = call.uses.list(entry.id, { limit: SHOWN_USES })
  const text = textOf(entry)
  return {
    ...summaryOf(call, entry),
    excerpt: match ?? (text === null ? null : clipped(call, text)),
    uses: uses.items.map((use) => nameUse(call, use)),
    useCount: uses.total
  }
}

function pageOf(call: HostReadCall<z.infer<typeof summariesInput>>) {
  const { input, resources, index } = call
  const route = readRoute(input.query)
  if (route) {
    const found = index.resolve(route)
    const items = found ? [listed(call, resources.require(found.resourceId), null)] : []
    return { items, total: items.length, nextCursor: null }
  }
  if (input.query === '') {
    const { items, nextCursor } = resources.list(input)
    return {
      items: items.map((entry) => listed(call, entry, null)),
      total: resources.count(),
      nextCursor
    }
  }
  const { items, ...page } = findSaved(call, input)
  return {
    items: items.map(({ resource, words }) => {
      const match = matchesOf(call.caller, resource.texts, words).find(
        ({ field }) => field !== 'name'
      )
      return listed(call, resources.require(resource.id), match?.excerpt ?? null)
    }),
    ...page
  }
}

/** What the app shows itself, without this panel. No answer holds an address before it is opened. */
export const hostReader: Readonly<Record<string, Command>> = {
  'provide.resources.summaries': hostRead(summariesInput, (call) => {
    const [project] = describeScopes(call.catalog, new Set([call.projectKey]))
    const { query, cursor } = call.input
    const { lastOutcome, nextStep, editedAt } = call.home.note()
    return {
      project: project ? clipped(call, project.label) : '',
      /** The handoff note, only with the first page of everything. */
      note: query === '' && !cursor ? { lastOutcome, nextStep, editedAt } : null,
      ...pageOf(call)
    }
  }),
  'provide.resources.detail': hostRead(detailInput, (call) => {
    const entry = call.resources.require(call.input.id)
    const { source, excerpt, guidance } = entry
    const uses = call.uses.list(entry.id, { limit: MAX_USES, cursor: call.input.cursor })
    return {
      ...summaryOf(call, entry),
      url: 'url' in source ? source.url : null,
      text: source.kind === 'snippet' ? source.text : excerpt,
      note: guidance && {
        description: guidance.description,
        assumption: guidance.assumption,
        sourceRevision: guidance.sourceRevision,
        editedAt: guidance.editedAt
      },
      uses: uses.items.map((use) => describeUse(call, use)),
      useCount: uses.total,
      nextCursor: uses.nextCursor
    }
  })
}
