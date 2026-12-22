import type { Context, Lease } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { IssueStore, IssueWriteScope } from '../issue-store'
import { readText } from '../issues-row-mapping'
import { digest } from '../profile.mjs'
import { alertRouter } from './workflow-owner-requests'
import type { AttentionPort, AttentionSubject } from './workflow-launch-ports'

function subjectKey(subject: AttentionSubject) {
  return subject.kind === 'offer'
    ? JSON.stringify(['offer', subject.offerId])
    : JSON.stringify(['revision', subject.workflowUid, subject.rev, subject.contentHash])
}

export function workflowAttention({ db, now }: IssueWriteScope, projectKey: string): AttentionPort {
  function record(
    kind: 'notify' | 'request' | 'resolve',
    body: unknown,
    subject?: AttentionSubject
  ) {
    const json = JSON.stringify(body)
    const id = digest(JSON.stringify([projectKey, kind, json]))
    const key = subject ? subjectKey(subject) : null
    const added = db
      .prepare(
        'INSERT OR IGNORE INTO workflow_notices(project_key,id,kind,payload,created) VALUES(?,?,?,?,?)'
      )
      .run(projectKey, id, kind, json, now)
    if (kind === 'resolve') {
      db.prepare('DELETE FROM workflow_alerts WHERE project_key=? AND subject=?').run(
        projectKey,
        key
      )
    } else if (added.changes) {
      db.prepare('INSERT INTO workflow_alerts(project_key,id,subject,due) VALUES(?,?,?,?)').run(
        projectKey,
        id,
        key,
        now
      )
    }
  }
  return {
    request: (message) => record('request', message, message.subject),
    resolve: (subject, outcome) => record('resolve', { subject, outcome }, subject),
    notify: (message) => record('notify', message)
  }
}
const notification = z.object({
  title: z.string(),
  body: z.string(),
  to: z.array(z.enum(['desktop', 'mobile'])).min(1)
})
const request = z.object({ title: z.string(), text: z.string() })

function message(kind: string, json: string) {
  const data: unknown = JSON.parse(json)
  if (kind === 'request') {
    const { title, text } = request.parse(data)
    return notification.parse({ title, body: text, to: ['desktop', 'mobile'] })
  }
  return notification.parse(data)
}

export async function deliverAlerts(
  store: IssueStore,
  projectKey: string,
  context: Pick<Context, 'projectAlerts' | 'contracts'>,
  lease: Lease
) {
  const db = store.connection()
  const rows = db
    .prepare(
      `SELECT id FROM workflow_alerts WHERE project_key=? AND due<=? ORDER BY due,id LIMIT 10`
    )
    .all(projectKey, Date.now())
  const route = alertRouter(db, projectKey, context.contracts)
  let failures = 0
  const postpone = (id: string, delay: number) =>
    store.write(Date.now(), (scope) => {
      scope.db
        .prepare('UPDATE workflow_alerts SET due=? WHERE project_key=? AND id=?')
        .run(scope.now + delay, projectKey, id)
    })
  const drop = (id: string) =>
    store.write(Date.now(), (scope) => {
      scope.db
        .prepare('DELETE FROM workflow_alerts WHERE project_key=? AND id=?')
        .run(projectKey, id)
    })
  for (const row of rows) {
    const id = readText(row, 'id')
    const alert = db
      .prepare(`SELECT n.kind,n.payload FROM workflow_alerts a JOIN workflow_notices n USING(project_key,id)
      WHERE a.project_key=? AND a.id=?`)
      .get(projectKey, id)
    if (!alert) {
      continue
    }
    const kind = readText(alert, 'kind')
    const payload = readText(alert, 'payload')
    const decision = route(kind, payload)
    if (decision !== 'send') {
      if (decision === 'covered') {
        drop(id)
      } else {
        postpone(id, 10_000)
      }
      continue
    }
    const { title, body, to } = message(kind, payload)
    try {
      await context.projectAlerts.send({
        projectKey,
        operationId: id,
        lease,
        title: title.trim().slice(0, 160) || 'Issues',
        body: body.slice(0, 1024),
        to: [...new Set(to)]
      })
    } catch {
      postpone(id, 60000)
      failures++
      continue
    }
    drop(id)
  }
  return failures
}
