import { describe, expect, it, vi } from 'vitest'
import {
  callMock,
  createParams,
  created,
  expectUsageError,
  listing,
  reply,
  run,
  useCli,
  worktree
} from './cli-main-fixture'

const CHILD_ID = 'repo::/tmp/repo/child'
const SET_CHILD = `worktree set --worktree id:${CHILD_ID}`
const PARENT_ID = 'repo::/tmp/repo/parent'
const LINEAR_URL = 'https://linear.app/stably/issue/STA-335/test-issue'

const child = (extra: Record<string, unknown> = {}) => ({
  worktree: { ...worktree('/tmp/repo/child', 'feature/child', 'repo'), ...extra }
})
const setParams = (overrides: Record<string, unknown> = {}) => ({
  worktree: `id:${CHILD_ID}`,
  displayName: undefined,
  linkedIssue: undefined,
  comment: undefined,
  workspaceStatus: undefined,
  parentWorktree: undefined,
  noParent: false,
  ...overrides
})
const sentParams = () => callMock.mock.calls[0]?.[1]

describe('quirky cli worktree set', () => {
  useCli()

  it('uses cwd when active is passed to worktree.set', async () => {
    reply(
      listing(
        worktree('/tmp/repo', 'main', 'repo'),
        worktree('/tmp/repo/feature', 'feature/foo', 'repo')
      ),
      {
        worktree: {
          id: 'repo::/tmp/repo/feature',
          branch: 'feature/foo',
          path: '/tmp/repo/feature',
          comment: 'hello'
        }
      }
    )

    await run('worktree set --worktree active --comment hello --json', '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.set',
      setParams({ worktree: 'id:repo::/tmp/repo/feature', comment: 'hello' })
    )
  })

  it('passes parent lineage through worktree.set', async () => {
    reply(
      child({
        parentWorktreeId: PARENT_ID,
        lineage: {
          worktreeId: CHILD_ID,
          worktreeInstanceId: 'child-instance',
          parentWorktreeId: PARENT_ID,
          parentWorktreeInstanceId: 'parent-instance',
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      })
    )

    await run(`${SET_CHILD} --parent-worktree id:${PARENT_ID} --json`)

    expect(callMock).toHaveBeenCalledWith(
      'worktree.set',
      setParams({ parentWorktree: `id:${PARENT_ID}` })
    )
  })

  it('resolves current for explicit parent-worktree on set', async () => {
    reply(
      listing(worktree('/tmp/repo/parent', 'feature/parent', 'repo')),
      child({ parentWorktreeId: PARENT_ID })
    )

    await run(`${SET_CHILD} --parent-worktree current --json`, '/tmp/repo/parent/src')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.set',
      setParams({ parentWorktree: `id:${PARENT_ID}` })
    )
  })

  it.each([
    [
      'contradictory parent flags before resolving selectors',
      '--parent-worktree current --no-parent --json',
      'Choose either --parent-worktree or --no-parent, not both.',
      '/tmp/not-managed'
    ],
    [
      'a bare --parent-worktree',
      '--parent-worktree --json',
      'Missing required --parent-worktree',
      '/tmp/repo'
    ],
    [
      'an invalid Linear issue value before RPC',
      '--linear-issue not-a-linear-link --json',
      'Pass a Linear issue identifier like STA-335',
      '/tmp/repo'
    ]
  ])('rejects %s on worktree.set', async (_name, flags, message, cwd) => {
    await expectUsageError(`${SET_CHILD} ${flags}`, message, cwd)
  })

  it.each([
    ['parent removal', '--no-parent', { noParent: true }],
    ['workspace status', '--workspace-status in-review', { workspaceStatus: 'in-review' }],
    [
      'Linear URL metadata',
      `--linear-issue ${LINEAR_URL}`,
      {
        linkedLinearIssue: 'STA-335',
        linkedLinearIssueWorkspaceId: null,
        linkedLinearIssueOrganizationUrlKey: 'stably'
      }
    ],
    [
      'a clear of all Linear metadata',
      '--linear-issue null',
      {
        linkedLinearIssue: null,
        linkedLinearIssueWorkspaceId: null,
        linkedLinearIssueOrganizationUrlKey: null
      }
    ]
  ])('passes %s through worktree.set', async (_name, flags, expected) => {
    reply(child())

    await run(`${SET_CHILD} ${flags} --json`)

    expect(callMock).toHaveBeenCalledWith('worktree.set', setParams(expected))
  })

  it.each([
    [`id:${CHILD_ID}`, '--unread', true],
    [`id:${CHILD_ID}`, '--read', false],
    ['id:folder-repo::/tmp/notes', '--unread', true],
    ['id:folder-repo::/tmp/notes', '--read', false]
  ])('passes %s %s through worktree.set as isUnread', async (selector, flag, isUnread) => {
    reply(child({ isUnread }))

    await run(`worktree set --worktree ${selector} ${flag} --json`)

    expect(callMock).toHaveBeenCalledExactlyOnceWith(
      'worktree.set',
      setParams({ worktree: selector, isUnread })
    )
  })

  it('leaves isUnread unchanged when neither --unread nor --read is passed', async () => {
    reply(child())

    await run(`${SET_CHILD} --comment hi --json`)

    expect(sentParams()).toHaveProperty('isUnread', undefined)
    expect(JSON.stringify(sentParams())).not.toContain('isUnread')
  })

  // `active` resolves through worktree.list, so any RPC here means validation ran too late.
  it.each([
    ['--unread --read', 'Choose either --unread or --read'],
    ['--read --unread', 'Choose either --unread or --read'],
    ['--read yes', '--read does not take a value'],
    ['--read=false', '--read does not take a value'],
    ['--read=', '--read does not take a value'],
    ['--unread=false', '--unread does not take a value'],
    ['--unread=', '--unread does not take a value'],
    ['--archive --unarchive', 'Choose either --archive or --unarchive'],
    ['--archive=', '--archive does not take a value'],
    ['--archive=yes', '--archive does not take a value'],
    ['--unarchive=false', '--unarchive does not take a value']
  ])('rejects %s on worktree.set before resolving selectors', async (flags, message) => {
    await expectUsageError(`worktree set --worktree active ${flags} --json`, message)
  })

  it('maps repeated --tag/--untag and --archive onto worktree.set', async () => {
    reply(child())

    await run(`${SET_CHILD} --tag urgent --tag release --untag later --archive --json`)

    expect(sentParams()).toMatchObject({
      addTags: ['urgent', 'release'],
      removeTags: ['later'],
      isArchived: true
    })
  })

  it('sends isArchived false for --unarchive and omits tag params when none are passed', async () => {
    reply(child())

    await run(`${SET_CHILD} --unarchive --json`)

    expect(sentParams()).toHaveProperty('isArchived', false)
    expect(JSON.stringify(sentParams())).not.toContain('Tags')
  })

  it('prints string and object warnings from worktree.set in text mode', async () => {
    reply({
      ...child(),
      warnings: ['archive_sleep_failed', { code: 'x', message: 'status missing' }]
    })

    await run(`${SET_CHILD} --archive`)

    expect(vi.mocked(console.error).mock.calls.flat()).toEqual([
      'warning: archive_sleep_failed',
      'warning: status missing'
    ])
  })
})

describe('quirky cli worktree create with a Linear issue', () => {
  useCli()

  const CREATE = 'worktree create --repo id:repo-1 --name feature'

  it('passes Linear issue metadata through worktree.create', async () => {
    reply(listing(worktree()), created('/tmp/repo/feature', 'feature'))

    await run(`${CREATE} --linear-issue ${LINEAR_URL} --json`)

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      createParams('feature', {
        linkedLinearIssue: 'STA-335',
        linkedLinearIssueWorkspaceId: null,
        linkedLinearIssueOrganizationUrlKey: 'stably',
        cwdParentWorktree: 'id:repo-1::/tmp/repo'
      })
    )
  })

  it('normalizes bare Linear identifiers through worktree.create', async () => {
    reply(created('/tmp/repo/feature', 'feature'))

    await run(`${CREATE} --linear-issue sta-335 --no-parent --json`)

    expect(callMock).toHaveBeenCalledWith(
      'worktree.create',
      createParams('feature', {
        linkedLinearIssue: 'STA-335',
        linkedLinearIssueWorkspaceId: null,
        // Why: a bare identifier carries no org, and the two scoping fields
        // describe the issue being replaced. Inheriting a stale org key would
        // pin the lookup to a workspace this issue does not live in.
        linkedLinearIssueOrganizationUrlKey: null,
        noParent: true
      })
    )
  })

  it.each([
    ['null', 'null', 'Omit --linear-issue on create'],
    ['invalid', 'not-a-linear-link', 'Pass a Linear issue identifier like STA-335'],
    ['missing', '', 'Missing value for --linear-issue']
  ])(
    'rejects %s Linear issue values on worktree.create before RPC',
    async (_name, value, message) => {
      const flag = value ? `--linear-issue ${value}` : '--linear-issue'
      await expectUsageError(`${CREATE} ${flag} --no-parent --json`, message)
    }
  )
})
