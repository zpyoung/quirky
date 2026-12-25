import { z } from 'zod'
import type { WorkstreamRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'

const workstreamId = z.string().min(1).max(256)
const listInput = z.union([
  /** These, in any state. One that is gone or restricted is left out. */
  z.strictObject({ ids: z.array(workstreamId).min(1).max(100) }),
  /** Every one that isn't archived, newest first. */
  z.strictObject({
    query: z.string().trim().max(200).optional(),
    limit: z.int().min(1).max(100).default(50),
    cursor: workstreamId.optional()
  })
])
const captureInput = z.strictObject({ type: z.literal('workstream'), id: workstreamId })

/** A request can answer 64 KB, so 100 names have to stay short. */
export const shownName = ({ name, slug }: WorkstreamRecord): string =>
  [...(name.trim() || slug)].slice(0, 100).join('')

/** Says nothing about members, sessions or paths. */
const summaryOf = (ws: WorkstreamRecord) => ({
  hostId: ws.ownerHostId,
  id: ws.id,
  name: shownName(ws),
  status: ws.status,
  updatedAt: ws.updatedAt
})

/** A restricted scope is an internal lease, so nobody is told that it exists. */
export function findShownWorkstream(
  db: WorkstreamsDb,
  projectKey: string,
  id: string
): WorkstreamRecord | null {
  const ws = db.getWorkstream(projectKey, id)
  return ws && !ws.restricted ? ws : null
}

export function listWorkstreamSummaries(db: WorkstreamsDb, projectKey: string, raw: unknown) {
  const input = listInput.parse(raw)
  if ('ids' in input) {
    const found = [...new Set(input.ids)].flatMap((id) => {
      const ws = findShownWorkstream(db, projectKey, id)
      return ws ? [summaryOf(ws)] : []
    })
    return { items: found, nextCursor: null }
  }
  const all = db
    .listWorkstreams(projectKey, { query: input.query })
    .toSorted((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
  // One that was archived between two pages still marks its place.
  const last = input.cursor ? findShownWorkstream(db, projectKey, input.cursor) : null
  const rest = last
    ? all.filter(
        (ws) =>
          ws.createdAt < last.createdAt || (ws.createdAt === last.createdAt && ws.id < last.id)
      )
    : all
  const items = rest.slice(0, input.limit)
  return {
    items: items.map(summaryOf),
    nextCursor: rest.length > input.limit ? (items.at(-1)?.id ?? null) : null
  }
}

/** Answers `captures.resolve`: what a Workstream is called now, at any point of its life. */
export function resolveWorkstreamCapture(db: WorkstreamsDb, projectKey: string, raw: unknown) {
  const ws = findShownWorkstream(db, projectKey, captureInput.parse(raw).id)
  return ws
    ? { state: 'found', title: shownName(ws), revision: String(ws.revision) }
    : { state: 'missing' }
}
