import type { Context, ConsultReceipt } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { projectIdentityFor } from './issue-project-resolution'
import { IssueStore } from './issue-store'
import { insertDecision, requireDecision } from './issues-decisions'
import { DecisionCreateInputSchema } from './issues-params'
import { ensureProject } from './issues-projects'
import { readText } from './issues-row-mapping'
import { digest, openStore } from './profile.mjs'

const text = z.string().max(20000)
const reviewed = z.strictObject({
  version: z.literal(1),
  projectKey: z.string().min(1),
  title: z.string().trim().min(1).max(300),
  context: text,
  summary: text,
  openPoints: text
})

export async function recordConsult(
  context: Context,
  input: unknown,
  disposed: () => boolean
): Promise<ConsultReceipt> {
  const caller = context.invocation
  const fields = reviewed.parse(input)
  const { projectKey } = fields
  if (
    caller?.kind !== 'consult' ||
    !/^[a-f0-9]{64}$/.test(caller.subject) ||
    caller.projectKeys.length !== 1 ||
    caller.projectKeys[0] !== projectKey ||
    disposed()
  ) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  const identity = projectIdentityFor(projectKey, catalog)
  if (!identity || !catalog.approved.includes(projectKey)) {
    throw new Error('scope_denied')
  }
  const { path, generation } = await context.profile.directory()
  const check = () => {
    if (!generation || disposed()) {
      throw new Error('stale_generation')
    }
  }
  check()
  const decision = DecisionCreateInputSchema.parse({
    target: { project: projectKey },
    title: fields.title,
    context: fields.context,
    decision: fields.summary,
    consequences: fields.openPoints
  })
  const hash = digest(JSON.stringify(fields))
  const store = new IssueStore(openStore(path), check)
  try {
    return store.write(Date.now(), (scope) => {
      const { db } = scope
      db.exec(`CREATE TABLE IF NOT EXISTS consult_receipts(
        project_key TEXT NOT NULL, operation TEXT NOT NULL, digest TEXT NOT NULL,
        uid TEXT NOT NULL REFERENCES decisions(uid), reference TEXT NOT NULL,
        PRIMARY KEY(project_key,operation)
      ) STRICT`)
      const existing = db
        .prepare(
          'SELECT digest,reference FROM consult_receipts WHERE project_key=? AND operation=?'
        )
        .get(projectKey, caller.subject)
      if (existing) {
        if (readText(existing, 'digest') !== hash) {
          throw new Error('revision_conflict')
        }
        return { reference: readText(existing, 'reference') }
      }
      ensureProject(scope, projectKey, identity)
      const uid = insertDecision(scope, projectKey, decision, { kind: 'human' })
      const reference = requireDecision(db, uid).id
      db.prepare(
        'INSERT INTO consult_receipts(project_key,operation,digest,uid,reference) VALUES (?,?,?,?,?)'
      ).run(projectKey, caller.subject, hash, uid, reference)
      return { reference }
    }).value
  } finally {
    store.close()
  }
}
