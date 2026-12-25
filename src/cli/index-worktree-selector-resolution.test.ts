import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const {
  callMock,
  runtimeClientConstructorMock,
  serveQuirkyAppMock,
  getDefaultUserDataPathMock,
  addEnvironmentFromPairingCodeMock,
  listEnvironmentsMock,
  spawnMock
} = vi.hoisted(() => ({
  callMock: vi.fn(),
  runtimeClientConstructorMock: vi.fn(),
  serveQuirkyAppMock: vi.fn(),
  getDefaultUserDataPathMock: vi.fn(() => '/tmp/quirky-user-data'),
  addEnvironmentFromPairingCodeMock: vi.fn(),
  listEnvironmentsMock: vi.fn(),
  spawnMock: vi.fn()
}))

vi.mock('./runtime-client', async () => {
  const { createRuntimeClientModuleMock } = await import('./index-test-harness.js')
  return createRuntimeClientModuleMock({
    callMock,
    runtimeClientConstructorMock,
    serveQuirkyAppMock,
    getDefaultUserDataPathMock
  })
})

vi.mock('./runtime/environments', () => ({
  addEnvironmentFromPairingCode: addEnvironmentFromPairingCodeMock,
  listEnvironments: listEnvironmentsMock,
  removeEnvironment: vi.fn(),
  resolveEnvironment: vi.fn()
}))

vi.mock('child_process', async () => {
  const { createChildProcessModuleMock } = await import('./index-test-harness.js')
  return createChildProcessModuleMock(spawnMock)
})

import { buildCurrentWorktreeSelector, main, normalizeWorktreeSelector } from './index'
import { buildWorktree, okFixture, queueFixtures, worktreeListFixture } from './test-fixtures'
import { useWorktreeAwarenessEnvironment } from './index-test-harness'

describe('quirky cli worktree awareness', () => {
  useWorktreeAwarenessEnvironment({
    callMock,
    serveQuirkyAppMock,
    getDefaultUserDataPathMock,
    addEnvironmentFromPairingCodeMock,
    listEnvironmentsMock,
    spawnMock
  })

  it('builds the current worktree selector from cwd', () => {
    expect(buildCurrentWorktreeSelector('/tmp/repo/feature')).toBe(
      `path:${path.resolve('/tmp/repo/feature')}`
    )
  })

  it('normalizes active/current worktree selectors to cwd', () => {
    const resolved = path.resolve('/tmp/repo/feature')
    expect(normalizeWorktreeSelector('active', '/tmp/repo/feature')).toBe(`path:${resolved}`)
    expect(normalizeWorktreeSelector('current', '/tmp/repo/feature')).toBe(`path:${resolved}`)
    expect(normalizeWorktreeSelector('branch:feature/foo', '/tmp/repo/feature')).toBe(
      'branch:feature/foo'
    )
  })

  it('shows the enclosing worktree for `worktree current`', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([
        buildWorktree('/tmp/repo', 'main'),
        buildWorktree('/tmp/repo/feature', 'feature/foo'),
        buildWorktree('/tmp/repo/feature', 'feature/foo', 'abc', 'duplicate-repo')
      ]),
      okFixture('req_1', {
        worktree: {
          id: 'repo::/tmp/repo/feature',
          branch: 'feature/foo',
          path: '/tmp/repo/feature'
        }
      })
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['worktree', 'current', '--json'], '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.list', {
      limit: 10_000
    })
    expect(callMock).toHaveBeenNthCalledWith(2, 'worktree.show', {
      worktree: 'id:repo::/tmp/repo/feature'
    })
    expect(logSpy).toHaveBeenCalledTimes(1)
  })

  it('resolves the invocation cwd from QUIRKY_CLI_CWD when no cwd is passed', async () => {
    // Why: the SSH relay bridge runs the CLI on the Quirky host with the remote
    // shell's cwd carried in QUIRKY_CLI_CWD (#7716); cwd-based selectors must
    // resolve against it, not the host process cwd.
    process.env.QUIRKY_CLI_CWD = '/tmp/repo/feature/src'
    try {
      queueFixtures(
        callMock,
        worktreeListFixture([
          buildWorktree('/tmp/repo', 'main'),
          buildWorktree('/tmp/repo/feature', 'feature/foo')
        ]),
        okFixture('req_1', {
          worktree: {
            id: 'repo::/tmp/repo/feature',
            branch: 'feature/foo',
            path: '/tmp/repo/feature'
          }
        })
      )
      vi.spyOn(console, 'log').mockImplementation(() => {})

      await main(['worktree', 'current', '--json'])

      expect(callMock).toHaveBeenNthCalledWith(2, 'worktree.show', {
        worktree: 'id:repo::/tmp/repo/feature'
      })
    } finally {
      delete process.env.QUIRKY_CLI_CWD
    }
  })

  it.skipIf(false)(
    'prepares and starts Claude Agent Teams in the current Quirky terminal',
    async () => {
      process.env.QUIRKY_PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
      queueFixtures(
        callMock,
        okFixture('req_agent_teams_prepare', {
          launch: {
            env: {
              CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
              TMUX: '/tmp/quirky-claude-agent-teams/team-1,0,1',
              TMUX_PANE: '%1',
              PATH: '/tmp/quirky-shim:/usr/bin'
            }
          }
        })
      )

      await main(['claude-teams'], '/tmp/repo')

      expect(callMock).toHaveBeenCalledWith('agentTeams.prepareLaunch', {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        prepareAuth: true,
        env: expect.objectContaining({
          QUIRKY_PANE_KEY: 'tab-1:11111111-1111-4111-8111-111111111111'
        })
      })
      expect(spawnMock).toHaveBeenCalledWith('claude', ['--teammate-mode', 'auto'], {
        stdio: 'inherit',
        env: expect.objectContaining({
          CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
          TMUX_PANE: '%1'
        })
      })
    }
  )

  it.skipIf(false)('passes Claude Agent Teams arguments through to Claude Code', async () => {
    process.env.QUIRKY_PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
    queueFixtures(
      callMock,
      okFixture('req_agent_teams_prepare', {
        launch: {
          env: {
            CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
            TMUX: '/tmp/quirky-claude-agent-teams/team-1,0,1',
            TMUX_PANE: '%1',
            PATH: '/tmp/quirky-shim:/usr/bin'
          }
        }
      })
    )

    await main(
      ['claude-teams', '--resume', 'session-1', '--model', 'sonnet', 'review this'],
      '/tmp/repo'
    )

    expect(spawnMock).toHaveBeenCalledWith(
      'claude',
      ['--teammate-mode', 'auto', '--resume', 'session-1', '--model', 'sonnet', 'review this'],
      {
        stdio: 'inherit',
        env: expect.objectContaining({
          CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
          TMUX_PANE: '%1'
        })
      }
    )
  })

  it.skipIf(false)('does not duplicate an explicit Claude teammate mode', async () => {
    process.env.QUIRKY_PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
    queueFixtures(
      callMock,
      okFixture('req_agent_teams_prepare', {
        launch: {
          env: {
            CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
            TMUX: '/tmp/quirky-claude-agent-teams/team-1,0,1',
            TMUX_PANE: '%1',
            PATH: '/tmp/quirky-shim:/usr/bin'
          }
        }
      })
    )

    await main(['claude-teams', '--teammate-mode', 'in-process'], '/tmp/repo')

    expect(spawnMock).toHaveBeenCalledWith(
      'claude',
      ['--teammate-mode', 'in-process'],
      expect.objectContaining({ stdio: 'inherit' })
    )
  })

  it('rejects remote `worktree current` without listing worktrees from client cwd', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const priorExitCode = process.exitCode

    await main(
      ['worktree', 'current', '--pairing-code', 'remote-runtime', '--json'],
      '/tmp/repo/src'
    )

    expect(callMock).not.toHaveBeenCalled()
    expect([...logSpy.mock.calls, ...errSpy.mock.calls].flat().join('\n')).toContain(
      'current is a local cwd shortcut and cannot be resolved against a remote runtime.'
    )
    expect([...logSpy.mock.calls, ...errSpy.mock.calls].flat().join('\n')).toContain(
      'id:<repo-id>::<path>'
    )
    expect(process.exitCode).toBe(2)

    process.exitCode = priorExitCode
  })

  it('uses the resolved enclosing worktree for other worktree consumers', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([buildWorktree('/tmp/repo/feature', 'feature/foo')]),
      okFixture('req_show', {
        worktree: {
          id: 'repo::/tmp/repo/feature',
          branch: 'feature/foo',
          path: '/tmp/repo/feature'
        }
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['worktree', 'show', '--worktree', 'current', '--json'], '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenNthCalledWith(2, 'worktree.show', {
      worktree: 'id:repo::/tmp/repo/feature'
    })
  })

  describe('worktree list --tag', () => {
    const tagged = { ...buildWorktree('/tmp/repo/a', 'a'), tags: ['Urgent', 'later'] }
    const other = { ...buildWorktree('/tmp/repo/b', 'b'), tags: ['later'] }
    const olderHost = buildWorktree('/tmp/repo/c', 'c')

    it('filters rows client-side, case-insensitively, without sending tag to the host', async () => {
      queueFixtures(callMock, worktreeListFixture([tagged, other, olderHost]))
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

      await main(['worktree', 'list', '--tag', 'urgent', '--json'], '/tmp/repo')

      expect(callMock.mock.calls[0]?.[1]).not.toHaveProperty('tag')
      const printed = JSON.parse(logSpy.mock.calls[0][0])
      expect(printed.result.worktrees.map((row: { id: string }) => row.id)).toEqual([tagged.id])
    })

    it('keeps a row that inherits the tag from its project or group', async () => {
      const inheriting = { ...other, inheritedTags: ['Urgent'] }
      queueFixtures(callMock, worktreeListFixture([inheriting, olderHost]))
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

      await main(['worktree', 'list', '--tag', 'urgent', '--json'], '/tmp/repo')

      expect(JSON.parse(logSpy.mock.calls[0][0]).result.worktrees).toEqual([inheriting])
    })

    it('excludes rows from older hosts and notes it on stderr in text mode only', async () => {
      queueFixtures(callMock, worktreeListFixture([tagged, olderHost]))
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await main(['worktree', 'list', '--tag', 'urgent'], '/tmp/repo')
      expect(errSpy).toHaveBeenCalledTimes(1)
      expect(String(errSpy.mock.calls[0][0])).toContain('do not support tags')

      errSpy.mockClear()
      queueFixtures(callMock, worktreeListFixture([tagged, olderHost]))
      await main(['worktree', 'list', '--tag', 'urgent', '--json'], '/tmp/repo')
      expect(errSpy).not.toHaveBeenCalled()
    })
  })

  it('prints portBlock as a port range in worktree show', async () => {
    queueFixtures(
      callMock,
      okFixture('req_show', {
        worktree: {
          ...buildWorktree('/tmp/repo/feature', 'feature/foo'),
          portBlock: { start: 41020, size: 10 }
        }
      })
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['worktree', 'show', '--worktree', 'id:repo::/tmp/repo/feature'], '/tmp/repo')

    const output = String(logSpy.mock.calls[0][0])
    expect(output).toContain('ports: 41020\u201341029 (PORT=41020)')
    expect(output).not.toContain('portBlock')
  })
})
