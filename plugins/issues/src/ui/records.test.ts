// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { linkedWork } from './records.js'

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
