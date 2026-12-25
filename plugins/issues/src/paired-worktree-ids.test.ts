import { expect, it } from 'vitest'
import { IssueStore } from './issue-store'
import {
  agentActor,
  fixtureCatalog,
  memoryStore,
  QUIRKY_KEY,
  QUIRKY_TARGET
} from './issues-fixtures'
import { IssuesService } from './issues-service'
import { IssueLinkInputSchema } from './issues-params'
import { withPairedWorktreeIds, withRecordedWorktreeIds } from './paired-worktree-ids'

it('gives a paired device no path in a worktree ID, and unlinks by the ID it gave', async () => {
  const db = memoryStore()
  const catalog = fixtureCatalog()
  const service = new IssuesService({
    db: new IssueStore(db, () => {}),
    catalog: () => catalog,
    approved: () => new Set([QUIRKY_KEY])
  })
  const text = { title: 'Slow search', description: 'See /work/quirky/search.ts' }
  await service.create({ target: QUIRKY_TARGET, kind: 'bug', ...text }, agentActor())
  const issue = { target: QUIRKY_TARGET, id: 'QRK-1' }
  const worktreeId = 'repo-quirky::/work/quirky'
  await service.link(
    { ...issue, work: { kind: 'worktree', worktreeId, name: 'quirky' } },
    agentActor()
  )

  const shown = withPairedWorktreeIds(await service.get(issue))
  const work = { kind: 'worktree', worktreeId: 'repo-quirky::quirky', name: 'quirky' }
  expect(shown).toMatchObject({
    issue: { ...text, filedBy: { worktreeId: work.worktreeId }, linkedWork: [work] }
  })
  expect(JSON.stringify(shown)).not.toContain('::/')

  const asked = { ...issue, work, remove: true }
  expect(withRecordedWorktreeIds(db, ['project:p-mobile'], asked)).toEqual(asked)
  const input = IssueLinkInputSchema.parse(withRecordedWorktreeIds(db, [QUIRKY_KEY], asked))
  await service.link(input, agentActor())
  expect((await service.get(issue)).issue.linkedWork).toEqual([])
})
