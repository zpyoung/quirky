// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { history, linkedWork } from './records.js'

// the linked work WRK-12 held once its Runewright PR merged
const issue = {
  relations: [],
  linkedWork: [
    {
      kind: 'worktree',
      worktreeId: 'repo-runewright::/work/wrk-12-pause-and-change-speed-from',
      name: 'wrk-12-pause-and-change-speed-from'
    },
    { kind: 'session', session: { terminalHandle: 'term-1' }, label: 'claude' },
    {
      kind: 'pr',
      provider: 'github',
      number: 25,
      url: 'https://github.com/acme/runewright/pull/25',
      title: 'WRK-12 Pause and change speed from the keyboard',
      state: 'merged',
      checks: 'success',
      via: 'started'
    }
  ]
}

it('names a linked pull request by number and state, not only by its title', () => {
  const node = linkedWork({ id: 'WRK-12', open: vi.fn() }, issue, vi.fn())
  const rows = [...node.querySelectorAll('.bar')].map((row) => row.firstChild?.textContent)
  expect(rows).toEqual([
    'wrk-12-pause-and-change-speed-from',
    'claude',
    'PR #25 merged · WRK-12 Pause and change speed from the keyboard'
  ])
})

it('offers undo only on the status changes the service can revert', () => {
  const save = vi.fn()
  const row = { actor: { kind: 'human' }, at: 1_700_000_000_000 }
  const items = [
    { ...row, id: 'a-edit', type: 'edit', from: { title: 'Old' }, to: { title: 'New' } },
    { ...row, id: 'a-status', type: 'status', from: { status: 'todo' }, to: { status: 'done' } },
    {
      ...row,
      id: 'a-claim',
      type: 'claim',
      from: { status: 'todo' },
      to: { status: 'in_progress' }
    }
  ]
  const node = history({ save }, items, true)
  expect(node.querySelectorAll('article')).toHaveLength(3)
  for (const undo of node.querySelectorAll('button')) {
    undo.click()
  }
  expect(save.mock.calls).toEqual([['undo', { activityId: 'a-status' }]])
})
