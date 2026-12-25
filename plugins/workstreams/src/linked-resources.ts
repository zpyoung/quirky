import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { findShownWorkstream, shownName } from './providers/workstream-directory'
import type { WorkstreamsDb } from './store/workstreams-db'

const PROVIDER = 'quirky.project-resources'

const subject = z.object({
  kind: z.enum(['resource', 'collection']),
  id: z.string(),
  name: z.string(),
  sourceKind: z.string().optional(),
  size: z.number().optional()
})
const linkSchema = z.object({
  id: z.string(),
  /** `linked`, `observed` or `verified`. The panel never mixes them. */
  basis: z.string(),
  subject,
  purpose: z.string(),
  note: z.string().nullable(),
  revision: z.number(),
  /** What Project Resources found when it last checked. Older versions leave it out. */
  health: z
    .object({ state: z.string(), reason: z.string().nullable(), checkedAt: z.number().nullable() })
    .nullish()
})
const listSchema = z.object({
  items: z.array(linkSchema),
  total: z.number(),
  nextCursor: z.string().nullable()
})
const candidatesSchema = z.object({ items: z.array(subject), total: z.number() })
const changedSchema = z.object({ status: z.string() })
const replySchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), code: z.string() })
])

const linkInput = z.object({
  workstreamId: z.string().min(1),
  operationId: z.string().min(8).max(100),
  subject: z.object({ kind: z.enum(['resource', 'collection']), id: z.string().min(1) }),
  purpose: z.string(),
  note: z.string().nullable().default(null)
})
const unlinkInput = z.object({
  workstreamId: z.string().min(1),
  operationId: z.string().min(8).max(100),
  id: z.string().min(1),
  expectedRevision: z.number().int().positive()
})

type Refusal = { ok: false; code: string }
type Reader = { db: WorkstreamsDb; projectKey: string }

/** `unavailable` means that Project Resources is off, too old, or not shared with this project. */
async function ask<T>(
  context: Context,
  projectKey: string,
  { name, input, result }: { name: string; input: Record<string, unknown>; result: z.ZodType<T> }
): Promise<{ ok: true; value: T } | Refusal> {
  const answer = await context.requests
    .send({ pluginKey: PROVIDER, projectKey, name, version: 1, input })
    .catch((error: unknown) =>
      error instanceof Error && error.message === 'scope_denied'
        ? ({ available: false } as const)
        : null
    )
  if (!answer) {
    return { ok: false, code: 'unreachable' }
  }
  if (!answer.available) {
    return { ok: false, code: 'unavailable' }
  }
  const reply = replySchema.safeParse(answer.result)
  if (!reply.success) {
    return { ok: false, code: 'unavailable' }
  }
  if (!reply.data.ok) {
    return { ok: false, code: reply.data.code }
  }
  const value = result.safeParse(reply.data.value)
  return value.success ? { ok: true, value: value.data } : { ok: false, code: 'unavailable' }
}

function callerKind({ invocation }: Context): 'desktop' | 'paired-device' {
  if (invocation?.kind !== 'desktop' && invocation?.kind !== 'paired-device') {
    throw new Error('scope_denied')
  }
  return invocation.kind
}

/** Project Resources owns every link. Nothing here reads or writes members, claims or leases. */
function targetOf({ db, projectKey }: Reader, workstreamId: string) {
  const ws = findShownWorkstream(db, projectKey, workstreamId)
  return ws && { ws, target: { hostId: ws.ownerHostId, id: ws.id } }
}

const isOpen = (status: string) => status === 'active' || status === 'stopped'

export async function readLinkedResources(
  context: Context,
  reader: Reader,
  { workstreamId, cursor }: { workstreamId: string; cursor?: string }
) {
  const canEdit = callerKind(context) === 'desktop'
  const found = targetOf(reader, workstreamId)
  if (!found) {
    return { ok: false, code: 'target_missing' }
  }
  const { ws, target } = found
  const page = await ask(context, reader.projectKey, {
    name: 'associations.list',
    input: {
      target,
      ...(cursor ? { cursor } : {}),
      ...(canEdit ? {} : { forPairedDevice: true })
    },
    result: listSchema
  })
  return page.ok ? { ...page, canEdit, canLink: canEdit && isOpen(ws.status) } : page
}

export async function readLinkCandidates(
  context: Context,
  reader: Reader,
  { workstreamId, query }: { workstreamId: string; query?: string }
) {
  if (callerKind(context) !== 'desktop') {
    throw new Error('scope_denied')
  }
  const found = targetOf(reader, workstreamId)
  return found
    ? ask(context, reader.projectKey, {
        name: 'associations.candidates',
        input: { target: found.target, query: query ?? '' },
        result: candidatesSchema
      })
    : { ok: false, code: 'target_missing' }
}

export async function linkResource(context: Context, reader: Reader, raw: unknown) {
  const { workstreamId, operationId, ...input } = linkInput.parse(raw)
  const found = targetOf(reader, workstreamId)
  if (!found) {
    return { ok: false, code: 'target_missing' }
  }
  const { ws, target } = found
  if (!isOpen(ws.status)) {
    return { ok: false, code: 'target_closed' }
  }
  return ask(context, reader.projectKey, {
    name: 'associations.link',
    input: { operationId, target: { ...target, name: shownName(ws) }, ...input },
    result: changedSchema
  })
}

/** An archived Workstream can still lose a link, because nothing in it changes. */
export async function unlinkResource(context: Context, reader: Reader, raw: unknown) {
  const { workstreamId, ...input } = unlinkInput.parse(raw)
  const found = targetOf(reader, workstreamId)
  return found
    ? ask(context, reader.projectKey, {
        name: 'associations.unlink',
        input: { ...input, target: found.target },
        result: changedSchema
      })
    : { ok: false, code: 'target_missing' }
}
