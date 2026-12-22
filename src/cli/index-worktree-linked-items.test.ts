import { describe, expect, it } from 'vitest'
import {
  callMock,
  expectUsageError,
  reply,
  run,
  stdout,
  useCli,
  worktree
} from './cli-main-fixture'

const LINK_FLAGS = [
  { flag: 'pr', field: 'linkedPR', value: '42', number: 42 },
  { flag: 'gitlab-issue', field: 'linkedGitLabIssue', value: '#53', number: 53 },
  { flag: 'gitlab-mr', field: 'linkedGitLabMR', value: '!77', number: 77 }
] as const

const ISSUE_URL = 'https://gitlab.example.com:8443/group/sub/project/-/work_items/53'
const CHILD = 'id:repo::/tmp/repo/child'
const linkedWorktree = () => worktree('/tmp/repo/child', 'linked-task', 'repo')
const answer = () => ({ worktree: linkedWorktree(), lineage: null, warnings: [] })
const otherFields = (field: string) =>
  LINK_FLAGS.map((entry) => entry.field).filter((other) => other !== field)

function targetArgs(command: 'create' | 'set'): string {
  return command === 'create'
    ? '--repo id:repo --name linked-task --no-parent'
    : `--worktree ${CHILD}`
}

describe('worktree issue and review metadata flags', () => {
  useCli()

  for (const command of ['create', 'set'] as const) {
    it.each(LINK_FLAGS)(`${command} sends --$flag to its own metadata field`, async (link) => {
      reply(answer())

      await run(`worktree ${command} ${targetArgs(command)} --${link.flag} ${link.value} --json`)

      expect(callMock).toHaveBeenCalledTimes(1)
      const [method, payload] = callMock.mock.calls[0]
      expect(method).toBe(`worktree.${command}`)
      expect(payload).toHaveProperty(link.field, link.number)
      for (const other of otherFields(link.field)) {
        expect(payload).not.toHaveProperty(other)
      }
    })

    it(`${command} omits all link keys when their flags are absent`, async () => {
      reply(answer())

      await run(`worktree ${command} ${targetArgs(command)} --json`)

      expect(callMock).toHaveBeenCalledTimes(1)
      for (const link of LINK_FLAGS) {
        expect(callMock.mock.calls[0][1]).not.toHaveProperty(link.field)
      }
    })
  }

  it.each(LINK_FLAGS)('set --$flag null clears only its own link', async (link) => {
    reply(answer())

    await run(`worktree set ${targetArgs('set')} --${link.flag} null --json`)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock.mock.calls[0][1]).toHaveProperty(link.field, null)
    for (const other of otherFields(link.field)) {
      expect(callMock.mock.calls[0][1]).not.toHaveProperty(other)
    }
  })

  it.each(LINK_FLAGS)('create refuses --$flag null before resolving a selector', async (link) => {
    await expectUsageError(
      `worktree create --name linked-task --${link.flag} null --json`,
      `Omit --${link.flag} on create`,
      '/tmp/not-managed'
    )
  })

  it.each([
    ['pr', '0'],
    ['pr', '-1'],
    ['pr', '1.5'],
    ['pr', '1e2'],
    ['pr', '0x2a'],
    ['pr', '9007199254740992'],
    ['pr', 'https://github.com/group/project/issues/42'],
    ['gitlab-issue', '!53'],
    ['gitlab-mr', '#77'],
    ['gitlab-issue', 'https://gitlab.com/group/project/-/merge_requests/53'],
    ['gitlab-mr', 'https://gitlab.com/group/project/-/work_items/77'],
    ['gitlab-issue', 'https://github.com/group/project/issues/53'],
    ['gitlab-mr', 'ftp://gitlab.com/group/project/-/merge_requests/77'],
    ['gitlab-issue', '9007199254740992'],
    ['gitlab-mr', '9'.repeat(400)],
    ['gitlab-mr', ''],
    ['gitlab-issue', '   ']
  ])('refuses --%s %s before resolving active or making RPC', async (flag, value) => {
    await expectUsageError(
      ['worktree', 'set', '--worktree', 'active', `--${flag}`, value, '--json'],
      'invalid_argument'
    )
  })

  it.each(LINK_FLAGS)('refuses a missing --$flag value before RPC', async (link) => {
    await run(`worktree set --worktree active --${link.flag} --json`)

    expect(callMock).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
  })

  it.each(LINK_FLAGS)('accepts the greatest safe integer for --$flag', async (link) => {
    reply(answer())

    await run(`worktree set ${targetArgs('set')} --${link.flag} 9007199254740991 --json`)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock.mock.calls[0][1]).toHaveProperty(link.field, Number.MAX_SAFE_INTEGER)
  })

  it.each(['create', 'set'])(
    '%s help describes the new flags and set-only clears',
    async (command) => {
      await run(`worktree ${command} --help`)

      const clear = command === 'create' ? '' : '|null'
      expect(stdout()).toContain(`--pr <number${clear}>`)
      for (const flag of ['gitlab-issue', 'gitlab-mr']) {
        expect(stdout()).toContain(`--${flag} <number|url${clear}>`)
      }
      expect(callMock).not.toHaveBeenCalled()
    }
  )
})

describe('GitLab flag project identity', () => {
  useCli()

  it.each([
    { source: 'https://gitlab.example.com:8443/group/sub/project', allowed: true },
    { source: 'https://gitlab.example.com:8443/group/foreign', allowed: false },
    { source: 'https://gitlab.example.com:8080/group/sub/project', allowed: false }
  ])('checks the stored source project $source on set', async ({ source, allowed }) => {
    reply(
      {
        worktree: {
          ...linkedWorktree(),
          linkedTaskSourceContext: {
            kind: 'task-source',
            provider: 'gitlab',
            projectId: 'project',
            hostId: 'local',
            providerIdentity: { provider: 'gitlab', webUrl: source }
          }
        }
      },
      answer()
    )

    await run(`worktree set --worktree ${CHILD} --gitlab-issue ${ISSUE_URL} --json`)

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.show', { worktree: CHILD })
    if (allowed) {
      expect(callMock).toHaveBeenNthCalledWith(
        2,
        'worktree.set',
        expect.objectContaining({ linkedGitLabIssue: 53 })
      )
      expect(callMock.mock.calls[1][1]).not.toHaveProperty('linkedWorkItem')
      expect(callMock.mock.calls[1][1]).not.toHaveProperty('linkedTaskSourceContext')
    } else {
      expect(callMock).toHaveBeenCalledTimes(1)
      expect(stdout()).toContain('must match the workspace source project')
      expect(process.exitCode).toBe(2)
    }
  })

  for (const command of ['create', 'set'] as const) {
    it.each([
      { remote: 'ssh://git@gitlab.example.com:2222/group/sub/project.git', allowed: false },
      { remote: 'https://gitlab.example.com:8443/group/sub/project.git', allowed: true },
      { remote: 'https://gitlab.example.com:8443/group/foreign.git', allowed: false },
      { remote: undefined, allowed: false }
    ])(`${command} checks the stored remote $remote`, async ({ remote, allowed }) => {
      if (command === 'set') {
        reply({ worktree: linkedWorktree() })
      }
      const identity = remote
        ? {
            gitRemoteIdentity: { remoteUrl: remote, canonicalKey: 'unused', remoteName: 'origin' }
          }
        : {}
      reply({ repo: { id: 'repo', kind: remote ? 'git' : 'folder', ...identity } }, answer())

      await run(`worktree ${command} ${targetArgs(command)} --gitlab-issue ${ISSUE_URL} --json`)

      const readCount = command === 'create' ? 1 : 2
      expect(callMock).toHaveBeenNthCalledWith(readCount, 'repo.show', { repo: 'id:repo' })
      if (allowed) {
        expect(callMock).toHaveBeenNthCalledWith(
          readCount + 1,
          `worktree.${command}`,
          expect.objectContaining({ linkedGitLabIssue: 53 })
        )
      } else {
        expect(callMock).toHaveBeenCalledTimes(readCount)
        expect(process.exitCode).toBe(2)
      }
    })
  }

  it('accepts an scp remote without guessing a web port', async () => {
    reply(
      {
        repo: { id: 'repo', gitRemoteIdentity: { remoteUrl: 'git@gitlab.com:group/project.git' } }
      },
      answer()
    )

    await run(
      `worktree create ${targetArgs('create')} --gitlab-mr https://gitlab.com/group/project/-/merge_requests/77/diffs --json`
    )

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      expect.objectContaining({ linkedGitLabMR: 77 })
    )
  })
})
