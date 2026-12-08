import { afterEach, describe, expect, it } from 'vitest'
import { AgentFinishedSource } from './agent-finished'
import { setWorkspaceLabelReader } from './item-origin'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const WORKTREE = 'repo-1::/work/native-picker'
const FOLDER = 'folder:11111111-1111-4111-8111-111111111111'

function setup() {
  const { ledger, dispose } = sourceTestLedger(() => 9_000)
  const source = new AgentFinishedSource({ ledger: () => ledger, now: () => 9_000 })
  const open = () => ledger.snapshot().filter((item) => item.kind === 'agent-finished')
  const ended = () => ledger.recent(9_000).filter((item) => item.kind === 'agent-finished')
  return { source, open, ended, dispose }
}

describe('AgentFinishedSource', () => {
  afterEach(() => {
    setWorkspaceLabelReader(null)
  })

  it('raises an update for a worktree, named for where the agent finished', () => {
    setWorkspaceLabelReader(() => ({
      projectLabel: 'quirky',
      workspaceLabel: 'native-picker',
      workspaceKind: 'git'
    }))
    const { source, open, dispose } = setup()

    source.noteRaised(WORKTREE, 4_000)

    expect(open()).toEqual([
      expect.objectContaining({
        holdKey: `done:${WORKTREE}:4000`,
        group: 'update',
        counted: false,
        title: 'An agent finished in native-picker',
        origin: expect.objectContaining({ projectLabel: 'quirky', worktreeId: WORKTREE })
      })
    ])
    dispose()
  })

  it('raises one for a folder workspace too', () => {
    setWorkspaceLabelReader(() => ({
      projectLabel: 'Research',
      workspaceLabel: 'Notes',
      workspaceKind: 'folder-workspace'
    }))
    const { source, open, dispose } = setup()

    source.noteRaised(FOLDER, 4_000)

    expect(open()[0]).toMatchObject({
      holdKey: `done:${FOLDER}:4000`,
      origin: expect.objectContaining({ workspaceKind: 'folder-workspace' })
    })
    dispose()
  })

  it('keeps one item while the flag stays up, however often an agent finishes', () => {
    const { source, open, dispose } = setup()
    source.noteRaised(WORKTREE, 4_000)
    source.noteRaised(WORKTREE, 5_000)
    expect(open()).toHaveLength(1)
    dispose()
  })

  it('ends as opened when the unread flag clears, and a later finish raises a new item', () => {
    const { source, open, ended, dispose } = setup()
    source.noteRaised(WORKTREE, 4_000)

    source.noteOpened(WORKTREE)

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toEqual({ by: 'you', reason: 'opened', at: 9_000 })
    source.noteRaised(WORKTREE, 6_000)
    expect(open()[0]?.holdKey).toBe(`done:${WORKTREE}:6000`)
    dispose()
  })

  it('ends as source-gone when the workspace is deleted', () => {
    const { source, open, ended, dispose } = setup()
    source.noteRaised(FOLDER, 4_000)

    source.noteGone(FOLDER)

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toEqual({ by: 'source', reason: 'source-gone', at: 9_000 })
    dispose()
  })

  it('reconciles with the flags: a read workspace opened, a missing one gone, an unread one stays', () => {
    const { source, open, ended, dispose } = setup()
    source.noteRaised(WORKTREE, 4_000)
    source.noteRaised(FOLDER, 4_000)
    source.noteRaised('repo-2::/work/other', 4_000)

    source.reconcile((key) => (key === WORKTREE ? 'unread' : key === FOLDER ? 'read' : 'gone'))

    expect(open().map((item) => item.source.id)).toEqual([WORKTREE])
    expect(
      ended()
        .map((item) => item.resolution?.reason)
        .sort()
    ).toEqual(['opened', 'source-gone'])
    dispose()
  })
})
