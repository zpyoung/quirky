import { expect, it } from 'vitest'
import { resolveCapture } from './captured-records'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, memoryStore, QUIRKY_KEY, QUIRKY_TARGET } from './issues-fixtures'
import { IssuesService } from './issues-service'

it('names a saved issue, decision or view as it is now, and only to its own project', async () => {
  const db = memoryStore()
  const catalog = fixtureCatalog()
  const service = new IssuesService({
    db: new IssueStore(db, () => {}),
    catalog: () => catalog,
    approved: () => new Set([QUIRKY_KEY, 'project:p-mobile'])
  })
  await service.create({ target: QUIRKY_TARGET, title: 'Slow search', kind: 'bug' }, HUMAN)
  await service.createDecision({ target: QUIRKY_TARGET, title: 'Use SQLite' }, HUMAN)
  const view = await service.saveView({ target: QUIRKY_TARGET, name: 'Bugs', filter: {} })
  const resolve = (type: string, id: string, projectKey = QUIRKY_KEY) =>
    resolveCapture(db, projectKey, { type, id })

  expect(resolve('issue', 'QRK-1')).toEqual({
    state: 'found',
    title: 'QRK-1 · Slow search',
    revision: '1'
  })
  const before = resolve('decision', 'QRK-D1')
  expect(before).toMatchObject({ title: 'QRK-D1 · Use SQLite' })
  expect(before).not.toHaveProperty('supersededBy')
  await service.createDecision({ target: QUIRKY_TARGET, title: 'Use Postgres' }, HUMAN)
  await service.updateDecision(
    { id: 'QRK-D1', status: 'superseded', supersededBy: 'QRK-D2' },
    HUMAN
  )
  expect(resolve('decision', 'QRK-D1')).toMatchObject({
    state: 'found',
    supersededBy: { id: 'QRK-D2', title: 'QRK-D2 · Use Postgres' }
  })
  const saved = resolve('view', view.id)
  expect(saved).toMatchObject({ state: 'found', title: 'Bugs' })
  for (const [type, id] of [
    ['issue', 'QRK-1'],
    ['decision', 'QRK-D1'],
    ['view', view.id]
  ] as const) {
    expect(resolve(type, id, 'project:p-mobile')).toEqual({ state: 'missing' })
  }

  await service.setSettings({ projectKey: QUIRKY_KEY, prefix: 'QA' }, HUMAN)
  await service.update({ id: 'QA-1', title: 'Slow issue search' }, HUMAN)
  expect(resolve('issue', 'QRK-1')).toMatchObject({ title: 'QA-1 · Slow issue search' })

  await service.saveView({
    target: QUIRKY_TARGET,
    id: view.id,
    name: 'Bugs',
    filter: { kind: ['bug'] }
  })
  expect(resolve('view', view.id)).not.toEqual(saved)
  await service.deleteView({ id: view.id })
  expect(resolve('view', view.id)).toEqual({ state: 'missing' })
  expect(resolve('issue', 'QA-9')).toEqual({ state: 'missing' })
  db.close()
})
