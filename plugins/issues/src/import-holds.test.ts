import { it, expect } from 'vitest'
import { inspectHolds, resolveHold } from './import-holds'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, memoryStore, QUIRKY_KEY, QUIRKY_TARGET } from './issues-fixtures'
import { IssuesService } from './issues-service'
import { reservationOf, takeWorkflowReservation } from './workflows/workflow-reservations'

it('requires project-scoped review before manual claims, starts or automation can take imported work', async () => {
  const db = memoryStore()
  const store = new IssueStore(db, () => {})
  const catalog = fixtureCatalog()
  const service = new IssuesService({
    db: store,
    catalog: () => catalog,
    approved: () => new Set([QUIRKY_KEY])
  })
  const target = QUIRKY_TARGET
  const result = await service.create(
    { target, title: 'Investigate a hang', kind: 'task', status: 'todo' },
    HUMAN
  )
  if (result.kind !== 'created') {
    throw new Error('Expected an issue')
  }
  const { uid, id, revision } = result.issue
  const key = QUIRKY_KEY
  db.prepare('INSERT INTO setup VALUES(1,?)').run(
    JSON.stringify({
      profile: 'abcdef1234567890',
      approval: 'private',
      counts: { issues: 400 },
      migration: 'native-to-plugin-v1'
    })
  )
  db.prepare("INSERT INTO workflow_review VALUES('reservation',?,?)").run(
    uid,
    JSON.stringify({ ref: 'opaque-operation', actor: 'private' })
  )
  db.prepare("INSERT INTO import_holds(category,identity,issue_uid) VALUES('reservation',?,?)").run(
    uid,
    uid
  )
  const list = inspectHolds(store, key, { projectKey: key })
  expect(JSON.stringify(list)).not.toMatch(/private|counts|7890/)
  expect(list.records).toMatchObject([
    { id, identity: uid, category: 'reservation', prior: 'opaque-operation', revision }
  ])
  const other = 'project:p-mobile'
  expect(inspectHolds(store, other, { projectKey: other }).records).toEqual([])
  expect((await service.claim({ target }, HUMAN)).issue).toBeNull()
  await expect(service.reserveStart({ id }, HUMAN)).rejects.toMatchObject({
    details: { reason: 'import_review' }
  })
  expect(
    store.write(1000, (scope) => takeWorkflowReservation(scope, uid, 'other-run', HUMAN)).value
  ).toBe(false)
  const decision = {
    projectKey: key,
    category: 'reservation',
    identity: uid,
    revision,
    outcome: 'finished',
    reference: 'work/4'
  }
  expect(() => resolveHold(store, other, 'owner', decision)).toThrow('scope_denied')
  expect(() => resolveHold(store, other, 'owner', { ...decision, projectKey: other })).toThrow(
    'changed'
  )
  expect(() => resolveHold(store, key, 'owner', { ...decision, revision: revision + 1 })).toThrow(
    'changed'
  )
  expect(() => resolveHold(store, key, 'owner', { ...decision, reference: ' ' })).toThrow()
  expect(reservationOf(db, uid, Date.now())?.holder).toBe('review')
  expect(resolveHold(store, key, 'owner', decision)).toEqual({ resolved: true })
  expect(() => resolveHold(store, key, 'owner', decision)).toThrow('changed')
  expect(db.prepare('SELECT resolved_by,outcome FROM import_holds').get()).toMatchObject({
    resolved_by: 'owner',
    outcome: 'finished'
  })
  expect(db.prepare('SELECT count(*) n FROM workflow_review').get()?.n).toBe(1)
  expect((await service.get({ id })).issue.linkedWork).toEqual([
    { kind: 'external', provider: 'import-review', reference: 'work/4' }
  ])
  expect(reservationOf(db, uid, Date.now())).toBeNull()
  expect((await service.claim({ target }, HUMAN)).issue?.uid).toBe(uid)
  store.close()
})
