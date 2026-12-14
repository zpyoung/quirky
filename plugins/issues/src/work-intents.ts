import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { IssueStore } from './issue-store'
import { pipelineDefinition, pipelineOutcome, pipelineToken } from './pipeline-contract'
import { digest } from './profile.mjs'
import { beginWork, consumeReservation, reserveIssueStart } from './issues-claim'
import { referenceOf, revision, scopedIssue, token } from './issue-exchange'
import { IssuesError } from './issues-error'
import { upsertLink } from './issues-relations'
import type { ProjectCatalog } from './projects'
import { resolveProjectKey } from './issue-project-resolution'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const base = {
  projectKey: z.string().min(1),
  operationId: token,
  uid: token,
  revision,
  workspace: z.string().min(1)
}
const plan = z.discriminatedUnion('provider', [
  z.strictObject({ ...base, provider: z.literal('quirky.workstreams') }),
  z.strictObject({
    ...base,
    provider: z.literal('quirky.pipelines'),
    definition: pipelineDefinition,
    operationId: pipelineToken,
    workspace: base.workspace.max(4110)
  })
])
const confirm = z.strictObject({ projectKey: base.projectKey, digest: hash })
const intentSchema = z.object({
  payload: z.string(),
  subject: token,
  expires_at: revision,
  digest: hash,
  status: z.enum(['pending', 'uncertain', 'applied', 'refused']),
  reservation: z.string().nullable(),
  reference: z.string().nullable()
})
type Intent = z.infer<typeof intentSchema>
const workstreamOutcome = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('committed'),
    operationId: token,
    reference: z.string().min(1).max(512)
  }),
  z.strictObject({ status: z.enum(['pending', 'missing', 'refused']), operationId: token })
])
const brief = (title: string) => title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 300)
const fingerprint = (subject: string, payload: string, expires: number) =>
  digest(JSON.stringify([1, subject, payload, expires]))
const actor = { kind: 'human' } as const

function describe(intent: Intent) {
  const request = plan.parse(JSON.parse(intent.payload))
  if (intent.digest !== fingerprint(intent.subject, intent.payload, intent.expires_at)) {
    throw new IssuesError('conflict', 'Damaged operation')
  }
  return {
    request,
    subject: intent.subject,
    status: intent.status,
    expiresAt: intent.expires_at,
    digest: intent.digest,
    reference: intent.reference
  }
}
function checkWorkspace(request: z.infer<typeof plan>, catalog: ProjectCatalog) {
  if (resolveProjectKey({ workspace: request.workspace }, catalog) !== request.projectKey) {
    throw new Error('scope_denied')
  }
}
function stage(store: IssueStore, subject: string, catalog: ProjectCatalog, input: unknown) {
  const request = plan.parse(input)
  const { projectKey, operationId } = request
  checkWorkspace(request, catalog)
  const payload = JSON.stringify(request)
  return store.write(Date.now(), ({ db, now }) => {
    const read = () =>
      db
        .prepare('SELECT * FROM work_intents WHERE project_key=? AND operation=?')
        .get(projectKey, operationId)
    const prior = read()
    if (prior) {
      const intent = intentSchema.parse(prior)
      if (intent.payload !== payload || intent.subject !== subject) {
        throw new IssuesError('conflict', 'Operation is already bound')
      }
      return describe(intent)
    }
    const issue = scopedIssue(db, projectKey, request.uid)
    if (issue.revision !== request.revision) {
      throw new IssuesError('conflict', 'Issue revision changed')
    }
    const expires = now + 10 * 60_000
    db.prepare(`INSERT INTO work_intents(project_key,operation,subject,payload,expires_at,digest,status)
    VALUES(?,?,?,?,?,?,'pending')`).run(
      projectKey,
      operationId,
      subject,
      payload,
      expires,
      fingerprint(subject, payload, expires)
    )
    return describe(intentSchema.parse(read()))
  }).value
}

export async function runWorkCommand(
  store: IssueStore,
  context: Context,
  catalog: ProjectCatalog,
  approved: ReadonlySet<string>,
  method: string,
  input: unknown
) {
  const { projectKey } = z.object({ projectKey: base.projectKey }).parse(input)
  const caller = context.invocation
  if (!caller || !approved.has(projectKey)) {
    throw new Error('scope_denied')
  }
  if (method === 'pipeline.list') {
    const { cursor } = z
      .strictObject({ projectKey: base.projectKey, cursor: pipelineToken.optional() })
      .parse(input)
    const response = await context.requests.send({
      pluginKey: 'quirky.pipelines',
      projectKey,
      version: 1,
      name: 'definitions.list',
      input: cursor ? { cursor, limit: 25 } : { limit: 25 }
    })
    if (!response.available) {
      return response
    }
    return z
      .strictObject({
        items: z.array(pipelineDefinition.extend({ title: z.string().max(300) })).max(25),
        cursor: pipelineToken.nullable()
      })
      .parse(response.result)
  }
  if (caller.kind !== 'desktop') {
    throw new Error('scope_denied')
  }
  if (method === 'start.options') {
    const check = async (pluginKey: string, names: string[]) => {
      try {
        for (const name of names) {
          const response = await context.availability.check({
            pluginKey,
            name,
            version: 1,
            projectKey
          })
          if (!response.available) {
            return response.reason
          }
        }
        return null
      } catch {
        return 'unavailable'
      }
    }
    const [workstreams, pipelines] = await Promise.all([
      check('quirky.workstreams', ['work.create', 'operations.get']),
      check('quirky.pipelines', ['definitions.list', 'runs.start', 'operations.get'])
    ])
    return { workstreams, pipelines }
  }
  if (method === 'start.plan') {
    return stage(store, caller.subject, catalog, input)
  }
  const approval = confirm.parse(input)
  const db = store.connection()
  const read = () => {
    const row = db
      .prepare('SELECT * FROM work_intents WHERE project_key=? AND subject=? AND digest=?')
      .get(projectKey, caller.subject, approval.digest)
    if (!row) {
      throw new IssuesError('not_found', 'Unknown operation')
    }
    return intentSchema.parse(row)
  }
  const prior = describe(read())
  if (method === 'start.cancel') {
    return store.write(Date.now(), () => {
      const change = db
        .prepare("UPDATE work_intents SET status='refused' WHERE digest=? AND status='pending'")
        .run(approval.digest)
      if (!change.changes) {
        throw new IssuesError('conflict', 'Only a pending start can be canceled. Check Reviews.')
      }
      return describe(read())
    }).value
  }
  const { request } = prior
  const { operationId, uid, provider: pluginKey } = request
  if (prior.status === 'applied' || prior.status === 'refused') {
    return prior
  }
  checkWorkspace(request, catalog)
  const send = (name: string, body: Record<string, unknown>) =>
    context.requests.send({ name, pluginKey, projectKey, version: 1, input: body })
  const prepared = store.write(Date.now(), (scope) => {
    const current = read()
    if (current.status !== 'pending') {
      return { dispatch: false, current } as const
    }
    if (scope.now >= current.expires_at) {
      throw new IssuesError('conflict', 'Start approval expired')
    }
    const issue = scopedIssue(db, projectKey, uid)
    if (
      issue.revision !== request.revision ||
      !['todo', 'backlog', 'triage'].includes(issue.status)
    ) {
      throw new IssuesError('conflict', 'Issue is no longer ready to start')
    }
    const reservation = reserveIssueStart(scope, issue, actor)
    // A timeout cannot release this lock. Only a terminal provider receipt can.
    db.prepare(
      'UPDATE issue_work_reservations SET expires_at=NULL WHERE issue_uid=? AND holder_ref=?'
    ).run(uid, reservation.reservationId)
    db.prepare("UPDATE work_intents SET status='uncertain',reservation=? WHERE digest=?").run(
      reservation.reservationId,
      approval.digest
    )
    return {
      dispatch: true,
      brief: brief(issue.title),
      tracker: { namespace: 'quirky.issues', ...referenceOf(issue) }
    } as const
  }).value
  if (!prepared.dispatch && prepared.current.status !== 'uncertain') {
    return describe(prepared.current)
  }
  let result: z.infer<typeof workstreamOutcome> | z.infer<typeof pipelineOutcome>
  let refusal: string | undefined
  try {
    const response = prepared.dispatch
      ? await send(pluginKey === 'quirky.workstreams' ? 'work.create' : 'runs.start', {
          operationId,
          workspace: request.workspace,
          brief: prepared.brief,
          tracker: prepared.tracker,
          approval: {
            subject: caller.subject,
            digest: approval.digest,
            expiresAt: prior.expiresAt
          },
          ...('definition' in request ? { definition: request.definition } : {})
        })
      : await send('operations.get', { operationId })
    if (!response.available) {
      if (!prepared.dispatch) {
        return { ...describe(read()), reason: response.reason }
      }
      refusal = response.reason
      result = { operationId, status: 'refused' }
    } else if (pluginKey === 'quirky.pipelines') {
      const receipt = pipelineOutcome.parse(response.result)
      if (receipt.status === 'refused') {
        refusal = receipt.reason
      }
      result = receipt
    } else {
      result = workstreamOutcome.parse(response.result)
    }
  } catch {
    return { ...describe(read()), reason: 'outcome_unknown' }
  }
  if (
    result.operationId !== operationId ||
    result.status === 'pending' ||
    result.status === 'missing'
  ) {
    return { ...describe(read()), reason: 'outcome_unknown' }
  }
  const grants = await context.projects.catalog()
  if (!grants.approved.includes(projectKey)) {
    throw new Error('scope_denied')
  }
  checkWorkspace(request, grants)
  return store.write(Date.now(), (scope) => {
    const current = read()
    if (current.status !== 'uncertain' || !current.reservation) {
      return describe(current)
    }
    const issue = scopedIssue(db, projectKey, uid)
    consumeReservation(scope, issue, current.reservation)
    scope.touch(projectKey)
    if (result.status === 'committed') {
      if (request.revision === issue.revision) {
        beginWork(scope, issue, { kind: 'agent', tool: pluginKey, model: null, session: {} }, actor)
      }
      upsertLink(
        scope,
        issue,
        { kind: 'external', provider: pluginKey, reference: result.reference },
        actor
      )
      db.prepare("UPDATE work_intents SET status='applied',reference=? WHERE digest=?").run(
        result.reference,
        approval.digest
      )
    } else {
      db.prepare("UPDATE work_intents SET status='refused' WHERE digest=?").run(approval.digest)
    }
    return { ...describe(read()), ...(refusal ? { reason: refusal } : {}) }
  }).value
}
