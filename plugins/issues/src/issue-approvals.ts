import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { digest } from './profile.mjs'
import { IssuesError } from './issues-error'
import type { IssueStore, IssueWriteScope, SqliteRow } from './issue-store'
import { ISSUE_KINDS, type IssueActor } from './issue-types'
import {
  lastEvent,
  referenceOf,
  referenceSchema,
  revision,
  scopedIssue,
  token
} from './issue-exchange'
import { requireIssue } from './issues-row-mapping'
import { upsertLink } from './issues-relations'
import { beginWork, consumeReservation, reserveIssueStart } from './issues-claim'
import { createIssue } from './issues-create'
import { projectIdentityFor } from './issue-project-resolution'
import type { ProjectCatalog } from './projects'

const request = z.strictObject({ operationId: token })
const subject = { uid: token, revision }
const work = { reference: z.string().min(1).max(512) }
const reserved = { ...subject, reservationId: token }
const change = z.discriminatedUnion('action', [
  request.extend({
    action: z.literal('propose'),
    draft: z.strictObject({
      title: z.string().trim().min(1).max(160),
      description: z.string().max(8192),
      kind: z.enum(ISSUE_KINDS).default('task')
    })
  }),
  request.extend({ action: z.literal('link'), ...subject, ...work }),
  request.extend({ action: z.literal('reserve'), ...subject }),
  request.extend({ action: z.literal('commit'), ...reserved, ...work }),
  request.extend({ action: z.literal('release'), ...reserved })
])
const receipt = z.strictObject({
  issue: referenceSchema.optional(),
  reservationId: token.optional(),
  expiresAt: revision.optional(),
  reference: z.string().max(512).optional(),
  duplicates: z.array(referenceSchema).optional()
})
const proof = z.string().regex(/^[a-f0-9]{64}$/)
const record = z.object({
  project_key: z.string(),
  consumer: token,
  operation: token,
  authority: proof,
  action: token,
  digest: proof,
  payload: z.string(),
  base_revision: revision,
  expires_at: revision,
  status: z.enum(['pending', 'applied', 'refused']),
  result: z.string().nullable()
})
type Pending = z.infer<typeof record>
function decode(row: SqliteRow | undefined) {
  if (!row) {
    throw new IssuesError('not_found', 'Unknown operation')
  }
  const entry = record.parse(row)
  const payload = change.parse(JSON.parse(entry.payload))
  if (
    entry.operation !== payload.operationId ||
    entry.action !== payload.action ||
    entry.digest !== calculateDigest(entry)
  ) {
    throw new IssuesError('conflict', 'Invalid approval')
  }
  return { entry, payload }
}
function calculateDigest(entry: Omit<Pending, 'digest' | 'result' | 'status'>) {
  return digest(
    JSON.stringify([
      1,
      entry.project_key,
      entry.consumer,
      entry.operation,
      entry.authority,
      entry.action,
      entry.payload,
      entry.base_revision,
      entry.expires_at
    ])
  )
}
function describe(entry: Pending, now: number) {
  return {
    operationId: entry.operation,
    digest: entry.digest,
    expiresAt: entry.expires_at,
    status: entry.status === 'pending' && entry.expires_at <= now ? 'expired' : entry.status,
    result: entry.result === null ? null : receipt.parse(JSON.parse(entry.result))
  }
}
function stale(): never {
  throw new IssuesError('conflict', 'Approval is stale or bound to a different action')
}

export function proposeChange(
  store: IssueStore,
  key: string,
  consumer: string,
  authority: string,
  action: string,
  input: unknown
) {
  const db = store.connection()
  const operationId = token.parse(z.object({ operationId: token }).parse(input).operationId)
  const existing = () =>
    db
      .prepare('SELECT * FROM requests WHERE project_key=? AND consumer=? AND operation=?')
      .get(key, consumer, operationId)
  if (action === 'outcome') {
    request.parse(input)
    return describe(decode(existing()).entry, Date.now())
  }
  const payload = change.parse({ ...z.record(z.string(), z.unknown()).parse(input), action })
  const json = JSON.stringify(payload)
  return store.write(Date.now(), (scope) => {
    const prior = existing()
    if (prior) {
      const { entry } = decode(prior)
      if (json !== entry.payload || entry.authority !== authority) {
        stale()
      }
      return describe(entry, scope.now)
    }
    if (
      payload.action !== 'propose' &&
      scopedIssue(db, key, payload.uid).revision !== payload.revision
    ) {
      stale()
    }
    const base = payload.action === 'propose' ? lastEvent(db, key) : payload.revision
    const expires = scope.now + 10 * 60_000
    const fingerprint = calculateDigest({
      project_key: key,
      consumer,
      operation: operationId,
      authority,
      action,
      payload: json,
      base_revision: base,
      expires_at: expires
    })
    db.prepare(`INSERT INTO requests(project_key,consumer,operation,authority,action,digest,payload,
    base_revision,expires_at,status) VALUES (?,?,?,?,?,?,?,?,?,'pending')`).run(
      key,
      consumer,
      operationId,
      authority,
      action,
      fingerprint,
      json,
      base,
      expires
    )
    return describe(decode(existing()).entry, scope.now)
  }).value
}

function apply(
  scope: IssueWriteScope,
  key: string,
  { entry, payload }: ReturnType<typeof decode>,
  catalog: ProjectCatalog
) {
  const { db } = scope
  const actor: IssueActor = { kind: 'agent', tool: entry.consumer, model: null, session: {} }
  if (payload.action === 'propose') {
    const identity = projectIdentityFor(key, catalog)
    if (!identity || lastEvent(db, key) !== entry.base_revision) {
      stale()
    }
    const result = createIssue(
      scope,
      key,
      identity,
      { target: { project: key }, ...payload.draft },
      actor
    )
    return result.kind === 'created'
      ? { issue: referenceOf(result.issue) }
      : { duplicates: result.matches.slice(0, 25).map((m) => referenceOf(m.issue)) }
  }
  const issue = scopedIssue(db, key, payload.uid)
  if (issue.revision !== entry.base_revision || payload.revision !== issue.revision) {
    stale()
  }
  if (payload.action === 'reserve') {
    const { reservationId, expiresAt } = reserveIssueStart(scope, issue, actor)
    return { issue: referenceOf(issue), reservationId, expiresAt }
  }
  if (payload.action === 'commit' || payload.action === 'release') {
    const owned = db
      .prepare(`SELECT 1 FROM requests WHERE project_key=? AND consumer=?
   AND action='reserve' AND status='applied' AND json_extract(result,'$.reservationId')=?
   AND json_extract(result,'$.issue.uid')=?`)
      .get(key, entry.consumer, payload.reservationId, issue.uid)
    if (!owned) {
      stale()
    }
    consumeReservation(scope, issue, payload.reservationId)
    if (payload.action === 'release') {
      scope.touch(key)
      return { issue: referenceOf(issue) }
    }
    beginWork(scope, issue, actor, actor)
  }
  upsertLink(
    scope,
    issue,
    { kind: 'external', provider: entry.consumer, reference: payload.reference },
    actor
  )
  return { issue: referenceOf(requireIssue(db, issue.uid)), reference: payload.reference }
}

const project = z.string().min(1)
const decision = z.strictObject({ projectKey: project, digest: proof, approve: z.boolean() })
export async function review(
  store: IssueStore,
  context: Context,
  approved: ReadonlySet<string>,
  catalog: ProjectCatalog,
  method: string,
  input: unknown
) {
  const { projectKey: key } = z.object({ projectKey: project }).parse(input)
  if (context.invocation?.kind !== 'desktop' || !approved.has(key)) {
    throw new Error('scope_denied')
  }
  const db = store.connection()
  if (method === 'approval.list') {
    return db
      .prepare(`SELECT * FROM requests WHERE project_key=? AND status='pending'
    AND expires_at>? ORDER BY expires_at LIMIT 25`)
      .all(key, Date.now())
      .map((row) => {
        const { entry, payload } = decode(row)
        return {
          ...describe(entry, Date.now()),
          consumer: entry.consumer,
          payload,
          revision: entry.base_revision
        }
      })
  }
  const params = decision.parse(input)
  const read = () =>
    decode(
      db.prepare('SELECT * FROM requests WHERE project_key=? AND digest=?').get(key, params.digest)
    )
  const { entry } = read()
  if (entry.status !== 'pending') {
    return describe(entry, Date.now())
  }
  if (
    params.approve &&
    !(await context.requests.verify({
      consumer: entry.consumer,
      projectKey: key,
      name: entry.action,
      version: 1,
      authority: entry.authority
    }))
  ) {
    throw new Error('scope_denied')
  }
  return store.write(Date.now(), (scope) => {
    const current = read()
    if (current.entry.status !== 'pending') {
      return describe(current.entry, scope.now)
    }
    if (current.entry.expires_at <= scope.now) {
      stale()
    }
    const result = params.approve
      ? JSON.stringify(receipt.parse(apply(scope, key, current, catalog)))
      : null
    db.prepare("UPDATE requests SET status=?, result=? WHERE digest=? AND status='pending'").run(
      params.approve ? 'applied' : 'refused',
      result,
      params.digest
    )
    return describe(read().entry, scope.now)
  }).value
}
