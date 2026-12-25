import { expect, it } from 'vitest'
import { exportRecord } from './exported-records'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, memoryStore, QUIRKY_KEY, QUIRKY_TARGET } from './issues-fixtures'
import { IssuesService } from './issues-service'

it('writes out what an issue or a decision says, and nothing about who worked on it', async () => {
  const db = memoryStore()
  const catalog = fixtureCatalog()
  const service = new IssuesService({
    db: new IssueStore(db, () => {}),
    catalog: () => catalog,
    approved: () => new Set([QUIRKY_KEY, 'project:p-mobile'])
  })
  const description = 'Typing is slow.\r\n\r\n## Steps\n1. Open search '
  await service.create(
    { target: QUIRKY_TARGET, title: 'Slow search', kind: 'bug', description },
    HUMAN
  )
  await service.createDecision(
    { target: QUIRKY_TARGET, title: 'Use SQLite', context: 'One file', decision: 'SQLite' },
    HUMAN
  )
  const exported = (type: string, id: string, projectKey = QUIRKY_KEY) =>
    exportRecord(db, projectKey, { type, id })

  expect(exported('issue', 'QRK-1')).toEqual({
    state: 'found',
    title: 'QRK-1 · Slow search',
    revision: '1',
    text: `Title: Slow search\nStatus: backlog\n\nDescription:\n${description}`
  })
  expect(exported('decision', 'QRK-D1')).toMatchObject({
    title: 'QRK-D1 · Use SQLite',
    text: [
      'Title: Use SQLite\nStatus: proposed',
      'Context:\nOne file',
      'Decision:\nSQLite',
      'Consequences:\n'
    ].join('\n\n')
  })

  await service.comment({ id: 'QRK-1', body: 'Ask Sam about it' }, HUMAN)
  await service.update({ id: 'QRK-1', status: 'in_progress' }, HUMAN)
  const later = exported('issue', 'QRK-1')
  expect(later).toMatchObject({
    text: `Title: Slow search\nStatus: in_progress\n\nDescription:\n${description}`
  })
  expect(later).not.toMatchObject({ revision: '1' })

  expect(exported('issue', 'QRK-1', 'project:p-mobile')).toEqual({ state: 'missing' })
  expect(exported('issue', 'QRK-9')).toEqual({ state: 'missing' })
  // Half as many characters as the answer may have bytes, but each quote takes two.
  await service.update({ id: 'QRK-1', description: '"'.repeat(32_768) }, HUMAN)
  expect(exported('issue', 'QRK-1')).toEqual({ state: 'too_large' })
  db.close()
})
