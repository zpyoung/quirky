import { expect, it } from 'vitest'
import { installExchange } from '../issue-exchange'
import { QUIRKY_KEY } from '../issues-fixtures'
import { notices } from '../panel-inbox'
import { hotBugs, workflowHarness } from './workflow-engine-fixtures'

it('paginates runs by insertion order at equal timestamps without leaking a foreign cursor', async () => {
  const h = workflowHarness()
  h.saveWorkflow(hotBugs())
  for (const title of ['First crash', 'Second crash', 'Third crash']) {
    await h.fileIssue(title, { priority: 'urgent' })
    await h.settle()
  }
  const db = h.store.connection()
  installExchange(db)
  db.exec('UPDATE workflow_runs SET created_at=100')
  const scope = { projectKeys: [QUIRKY_KEY], limit: 2 }
  const first = h.engine.listRuns(scope)
  expect(first.map((item) => item.issueTitle)).toEqual(['Third crash', 'Second crash'])
  const beforeRunId = first[1].id
  await h.fileIssue('Latest crash', { priority: 'urgent' })
  await h.settle()
  const second = h.engine.listRuns({ ...scope, beforeRunId })
  expect(second.map((item) => item.issueTitle)).toEqual(['First crash'])
  expect(h.engine.listRuns({ ...scope, beforeRunId: second[0].id })).toEqual([])
  expect(h.engine.listRuns({ ...scope, beforeRunId: 'unavailable' })).toEqual([])
  db.prepare("UPDATE workflow_runs SET project_key = 'folder:private' WHERE id = ?").run(
    beforeRunId
  )
  expect(h.engine.listRuns({ ...scope, beforeRunId })).toEqual([])
})

it('scopes notification pages and their cursors independently of the run list', () => {
  const h = workflowHarness()
  const db = h.store.connection()
  installExchange(db)
  const insert = db.prepare("INSERT INTO workflow_notices VALUES (?,?,'notify','{}',100)")
  for (let i = 10; i <= 40; i++) {
    insert.run(QUIRKY_KEY, String(i))
  }
  insert.run('folder:other', 'private')
  const query = (before?: string) => notices(db, QUIRKY_KEY, { projectKey: QUIRKY_KEY, before })
  const first = query()
  expect(first.items).toHaveLength(30)
  expect(first.before).toBe('11')
  expect(query('11')).toMatchObject({ items: [{ id: '10' }], before: null })
  expect(query('private')).toEqual({ items: [], before: null })
  expect(() => notices(db, QUIRKY_KEY, { projectKey: 'folder:other' })).toThrow()
})
