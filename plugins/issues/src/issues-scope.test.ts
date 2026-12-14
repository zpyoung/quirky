import { expect, it } from 'vitest'
import { IssueStore } from './issue-store'
import {
  fixtureCatalog,
  fixtureWorktree,
  HUMAN,
  memoryStore,
  QUIRKY_KEY,
  QUIRKY_TARGET
} from './issues-fixtures'
import { IssuesService } from './issues-service'

it('limits lookup, alias, group reads, activity, views and reservations to current grants', async () => {
  const db = memoryStore()
  const store = new IssueStore(db, () => {})
  const catalog = fixtureCatalog()
  const allowed = new Set([QUIRKY_KEY, 'project:p-mobile', 'folder:f-notes'])
  const service = new IssuesService({ db: store, catalog: () => catalog, approved: () => allowed })
  const result = await service.create(
    { target: QUIRKY_TARGET, title: 'Private', kind: 'task', status: 'todo' },
    HUMAN
  )
  if (result.kind !== 'created') {
    throw new Error('Expected a new issue')
  }
  const ref = { id: result.issue.id }
  const { reservationId } = await service.reserveStart(ref, HUMAN)
  const view = await service.saveView({ target: QUIRKY_TARGET, name: 'Private', filter: {} })
  const { activity } = await service.get(ref)
  await service.setSettings({ projectKey: QUIRKY_KEY, prefix: 'QA' }, HUMAN)
  allowed.delete(QUIRKY_KEY)
  await expect(service.get(ref)).rejects.toMatchObject({ code: 'not_found' })
  await expect(service.comment({ id: 'QA-1', body: 'no' }, HUMAN)).rejects.toMatchObject({
    code: 'not_found'
  })
  await expect(service.undo({ activityId: activity[0].id }, HUMAN)).rejects.toMatchObject({
    code: 'not_found'
  })
  await expect(service.releaseStart({ reservationId })).rejects.toMatchObject({ code: 'not_found' })
  await expect(service.deleteView({ id: view.id })).rejects.toMatchObject({ code: 'not_found' })
  expect((await service.list({ target: { group: 'g-platform' } })).projectKeys).toEqual([
    'project:p-mobile'
  ])
  expect(db.prepare('SELECT count(*) n FROM issue_work_reservations').get()?.n).toBe(1)
  allowed.clear()
  await expect(service.claim({ target: QUIRKY_TARGET }, HUMAN)).rejects.toMatchObject({
    code: 'not_found'
  })
  expect((await service.summary({ target: { group: 'g-platform' } })).perProject).toEqual([])
  store.close()
})

it('shares IDs across sibling and deleted worktrees, with separate numbering in a folder', async () => {
  const store = new IssueStore(memoryStore(), () => {})
  const catalog = fixtureCatalog()
  catalog.worktrees.push(fixtureWorktree('second', 'repo-quirky', 'p-quirky'))
  const service = new IssuesService({
    db: store,
    catalog: () => catalog,
    approved: () => new Set([QUIRKY_KEY, 'folder:f-notes'])
  })
  await service.create({ target: QUIRKY_TARGET, title: 'First', kind: 'bug' }, HUMAN)
  catalog.worktrees.shift()
  expect(
    (await service.get({ target: { workspace: 'worktree:second' }, id: 'QRK-1' })).issue.title
  ).toBe('First')
  const target = { workspace: 'folder:f-notes' }
  await service.create({ target, title: 'Folder', kind: 'task' }, HUMAN)
  expect((await service.list({ target })).issues.map((issue) => issue.number)).toEqual([1])
  await expect(service.get({ id: 'QRK-1', target })).rejects.toMatchObject({ code: 'not_found' })
  store.close()
})

it('rolls back allocation, mutation and event together if the lease is lost or the log write fails', async () => {
  const db = memoryStore()
  let valid = true
  const store = new IssueStore(db, () => {
    if (!valid) {
      throw new Error('expired')
    }
  })
  const service = new IssuesService({
    db: store,
    catalog: fixtureCatalog,
    approved: () => new Set([QUIRKY_KEY])
  })
  await service.getSettings(QUIRKY_KEY)
  const input = { target: QUIRKY_TARGET, title: 'Atomic', kind: 'task' } as const
  await expect(
    service.create(input, HUMAN, () => {
      valid = false
    })
  ).rejects.toThrow('expired')
  valid = true
  db.exec(
    "CREATE TEMP TRIGGER reject_event BEFORE INSERT ON workflow_change_log BEGIN SELECT RAISE(ABORT,'unavailable'); END"
  )
  await expect(service.create(input, HUMAN)).rejects.toThrow('unavailable')
  db.exec('DROP TRIGGER reject_event')
  expect(db.prepare('SELECT count(*) n FROM issues').get()?.n).toBe(0)
  expect(db.prepare('SELECT next_issue_seq n FROM projects').get()?.n).toBe(1)
  expect(db.prepare('SELECT count(*) n FROM workflow_change_log').get()?.n).toBe(0)
  await service.create(input, HUMAN)
  expect(
    db
      .prepare('SELECT i.number n FROM issues i JOIN workflow_change_log c ON i.uid=c.issue_uid')
      .all()
  ).toEqual([{ n: 1 }])
  store.close()
})

it('pages tied decision numbers across a group and rechecks grants on continuation', async () => {
  const store = new IssueStore(memoryStore(), () => {})
  const mobile = 'project:p-mobile'
  const allowed = new Set([QUIRKY_KEY, mobile])
  const service = new IssuesService({ db: store, catalog: fixtureCatalog, approved: () => allowed })
  const target = { group: 'g-platform' }
  const create = async (key: string, title: string) =>
    (
      await service.createDecision(
        { target: { project: key }, title, context: 'Detailed notes' },
        HUMAN
      )
    ).decision
  const desktopDecision = await create(QUIRKY_KEY, 'Check desktop')
  const phoneDecision = await create(mobile, 'Check phone')
  const first = await service.listDecisions({ target, limit: 1 })
  expect(first.items.map((d) => d.uid)).toEqual([desktopDecision.uid])
  expect(first.items[0]).not.toHaveProperty('context')
  const cursor = first.cursor
  if (!cursor) {
    throw new Error('Expected a second page')
  }
  const successor = await create(mobile, 'Update phone')
  await service.updateDecision(
    { id: phoneDecision.id, status: 'superseded', supersededBy: successor.id },
    HUMAN
  )
  const next = await service.listDecisions({ target, cursor, limit: 1 })
  expect(next).toMatchObject({
    items: [{ uid: phoneDecision.uid, supersededBy: successor.id }],
    cursor: null
  })
  expect((await service.getDecision({ id: phoneDecision.id })).decision.context).toBe(
    'Detailed notes'
  )
  allowed.delete(mobile)
  expect(await service.listDecisions({ target, cursor })).toEqual({ items: [], cursor: null })
  await expect(service.getDecision({ id: phoneDecision.id })).rejects.toMatchObject({
    code: 'not_found'
  })
  store.close()
})

it('never follows project-mismatched aliases, blockers or decision references', async () => {
  const db = memoryStore()
  const store = new IssueStore(db, () => {})
  const mobile = 'project:p-mobile'
  const allowed = new Set([QUIRKY_KEY, mobile])
  const service = new IssuesService({ db: store, catalog: fixtureCatalog, approved: () => allowed })
  const target = QUIRKY_TARGET
  const local = await service.create(
    { target, title: 'Local ticket', kind: 'task', status: 'todo' },
    HUMAN
  )
  const other = await service.create(
    { target: { project: mobile }, title: 'Private ticket', kind: 'task', status: 'todo' },
    HUMAN
  )
  if (local.kind !== 'created' || other.kind !== 'created') {
    throw new Error('Expected two independent issues')
  }
  const { decision } = await service.createDecision({ target, title: 'Local decision' }, HUMAN)
  allowed.delete(mobile)
  db.prepare("INSERT INTO aliases VALUES (?, 'misplaced', ?)").run(QUIRKY_KEY, other.issue.uid)
  db.prepare("INSERT INTO relations(from_uid,kind,to_uid) VALUES (?, 'blocks', ?)").run(
    other.issue.uid,
    local.issue.uid
  )
  db.prepare('UPDATE decisions SET related_issue_uids_json=? WHERE uid=?').run(
    JSON.stringify([other.issue.uid]),
    decision.uid
  )
  await expect(service.get({ id: 'misplaced' })).rejects.toMatchObject({ code: 'not_found' })
  expect((await service.list({ target, readyOnly: true })).issues).toMatchObject([
    { uid: local.issue.uid, relations: [] }
  ])
  expect((await service.getDecision({ id: decision.id })).decision.relatedIssueIds).toEqual([])
  expect((await service.claim({ target }, HUMAN)).issue?.uid).toBe(local.issue.uid)
  store.close()
})
