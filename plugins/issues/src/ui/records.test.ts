// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { editIssue, history, linkedWork } from './records.js'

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

async function saveEdit(edits: Record<string, string>) {
  const shown = {
    id: 'WRK-12',
    uid: 'issue-12',
    revision: 4,
    title: 'Pause from the keyboard',
    description: '',
    kind: 'task',
    status: 'backlog',
    priority: 'none',
    location: null,
    labels: [
      { name: 'needs design, copy', color: 'gray' },
      { name: 'ui', color: 'blue' }
    ]
  }
  const updates: Record<string, unknown>[] = []
  const [, editor] = await editIssue({
    id: shown.id,
    call: async (name: string, input: Record<string, unknown>) => {
      if (name === 'update') {
        updates.push(input)
      }
      return { issue: shown }
    },
    perform: (run: () => Promise<void>) => run(),
    clear: vi.fn(),
    render: vi.fn(),
    go: vi.fn()
  })
  for (const [name, value] of Object.entries(edits)) {
    editor.querySelector(`[name="${name}"]`).value = value
  }
  editor.querySelector('[data-commit]').click()
  await vi.waitFor(() => expect(updates).toHaveLength(1))
  return updates[0]
}

it('leaves labels out of an edit that only changes the title', async () => {
  const update = await saveEdit({ title: 'Pause and resume from the keyboard' })
  expect(update).toMatchObject({ id: 'WRK-12', title: 'Pause and resume from the keyboard' })
  expect(update).not.toHaveProperty('labels')
})

it('keeps a label holding a comma whole when another label is added or removed', async () => {
  const added = await saveEdit({ labels: 'needs design, copy, ui, urgent' })
  expect(added.labels).toEqual(['needs design, copy', 'ui', 'urgent'])
  const removed = await saveEdit({ labels: 'needs design, copy' })
  expect(removed.labels).toEqual(['needs design, copy'])
})
