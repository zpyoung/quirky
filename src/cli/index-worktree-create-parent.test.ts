import { describe, expect, it, vi } from 'vitest'
import {
  callMock,
  calledMethods,
  createParams,
  created,
  expectUsageError,
  listing,
  logged,
  stdout,
  reply,
  rpcFailure,
  run,
  stderr,
  useCli,
  worktree
} from './cli-main-fixture'

const CREATE_CHILD = 'worktree create --repo id:repo-1 --name child'
const PARENT_SRC = '/tmp/repo/parent/src'

function workspaceLineage(parentWorkspaceKey: string, source: string, confidence = 'explicit') {
  return {
    childWorkspaceKey: 'worktree:repo-1::/tmp/repo/child',
    childInstanceId: 'child-instance',
    parentWorkspaceKey,
    parentInstanceId: null,
    origin: 'cli',
    capture: { source, confidence },
    createdAt: 1
  }
}

describe('quirky cli worktree create lineage', () => {
  useCli()

  it('refuses to infer a child project from two registrations of the same checkout', async () => {
    reply(listing(worktree(), worktree('/tmp/repo', 'main', 'repo-2')))

    await run('worktree create --name child --no-parent --json', '/tmp/repo/sub')

    expect(stdout()).toContain('selector_ambiguous')
    expect(calledMethods()).not.toContain('worktree.create')
  })

  it('passes an explicit parent through worktree.create without cwd inference', async () => {
    const lineage = {
      worktreeId: 'repo-1::/tmp/repo/child',
      worktreeInstanceId: 'child-instance',
      parentWorktreeId: 'repo-1::/tmp/repo/parent',
      parentWorktreeInstanceId: 'parent-instance',
      origin: 'cli',
      capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
      createdAt: 1
    }
    reply({
      worktree: {
        ...worktree('/tmp/repo/child', 'child'),
        parentWorktreeId: 'repo-1::/tmp/repo/parent',
        lineage
      },
      lineage,
      warnings: []
    })

    await run(`${CREATE_CHILD} --parent-worktree id:repo-1::/tmp/repo/parent --json`, PARENT_SRC)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith(
      'worktree.create',
      createParams('child', { parentWorktree: 'id:repo-1::/tmp/repo/parent' })
    )
  })

  it('routes traditional parent-worktree selectors through parentWorktree', async () => {
    reply(created())

    await run(`${CREATE_CHILD} --parent-worktree branch:feature/parent --json`, PARENT_SRC)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith(
      'worktree.create',
      createParams('child', { parentWorktree: 'branch:feature/parent' })
    )
  })

  it.each([
    ['folder:folder-1', 'folder:folder-1'],
    ['worktree:repo-1::/tmp/repo/parent', 'worktree:repo-1::/tmp/repo/parent'],
    ['id:folder:folder-1', 'folder:folder-1'],
    ['id:worktree:repo-1::/tmp/repo/parent', 'worktree:repo-1::/tmp/repo/parent']
  ])('routes parent-worktree %s through parentWorkspace', async (selector, parentWorkspace) => {
    reply({
      ...created(),
      workspaceLineage: workspaceLineage(parentWorkspace, 'explicit-cli-flag')
    })

    await run(`${CREATE_CHILD} --parent-worktree ${selector} --json`, PARENT_SRC)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith(
      'worktree.create',
      createParams('child', { parentWorkspace })
    )
  })

  it('passes folder workspace environment lineage through worktree.create', async () => {
    process.env.QUIRKY_WORKSPACE_ID = 'folder:folder-1'
    reply(listing(worktree()), {
      ...created(),
      workspaceLineage: workspaceLineage('folder:folder-1', 'env-workspace', 'inferred')
    })

    await run(`${CREATE_CHILD} --json`)

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      createParams('child', {
        envParentWorkspace: 'folder:folder-1',
        cwdParentWorktree: 'id:repo-1::/tmp/repo'
      })
    )
  })

  it('resolves current for explicit parent-worktree on create', async () => {
    reply(listing(worktree('/tmp/repo/parent', 'feature/parent')), created())

    await run(`${CREATE_CHILD} --parent-worktree current --json`, PARENT_SRC)

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      createParams('child', { parentWorktree: 'id:repo-1::/tmp/repo/parent' })
    )
  })

  it.each(['current', 'active'])(
    'routes the %s folder workspace parent selector through parentWorkspace on create',
    async (selector) => {
      const folder = {
        ...worktree('/tmp/folder', '', 'folder-workspace:group-1'),
        id: 'folder:folder-1',
        displayName: 'Folder'
      }
      reply(listing(folder), {
        ...created(),
        workspaceLineage: workspaceLineage('folder:folder-1', 'explicit-cli-flag')
      })

      await run(`${CREATE_CHILD} --parent-worktree ${selector} --json`, '/tmp/folder/src')

      expect(callMock).toHaveBeenNthCalledWith(
        2,
        'worktree.create',
        createParams('child', { parentWorkspace: 'folder:folder-1' })
      )
    }
  )

  it.each([
    [
      'contradictory parent flags before resolving selectors',
      '--parent-worktree current --no-parent --json',
      'Choose either one parent selector or --no-parent.',
      '/tmp/not-managed'
    ],
    [
      'the removed --parent-workspace in text output',
      '--parent-workspace folder:folder-1',
      'Unknown flag --parent-workspace for command: worktree create',
      '/tmp/repo'
    ],
    [
      'the removed --parent-workspace in json output',
      '--parent-workspace folder:folder-1 --json',
      'Unknown flag --parent-workspace for command: worktree create',
      '/tmp/repo'
    ],
    [
      'a bare --parent-worktree',
      '--parent-worktree --json',
      'Missing required --parent-worktree',
      '/tmp/repo'
    ]
  ])('rejects %s', async (_name, flags, message, cwd) => {
    await expectUsageError(`${CREATE_CHILD} ${flags}`, message, cwd)
  })

  it('reports runtime parent selector failures without hidden flag guidance', async () => {
    callMock.mockRejectedValueOnce(
      rpcFailure({
        code: 'LINEAGE_PARENT_NOT_FOUND',
        message: 'Parent selector was not found.',
        data: {
          nextSteps: [
            'Pass a valid --parent-worktree selector such as folder:<id>, worktree:<worktreeId>, id:<repo-id>::<path>, branch:<branch>, issue:<number>, path:<absolute-path>, or active/current.',
            'Retry with --no-parent to create without lineage.'
          ]
        }
      })
    )

    await run(`${CREATE_CHILD} --parent-worktree folder:missing --json`)

    expect(callMock).toHaveBeenCalledWith(
      'worktree.create',
      createParams('child', { parentWorkspace: 'folder:missing' })
    )
    const output = logged()
    expect(output).toContain('"ok": false')
    expect(output).toContain('Parent selector was not found.')
    expect(output).toContain('--parent-worktree selector')
    expect(output).not.toContain('--parent-workspace')
    expect(console.error).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  it('passes no-parent through worktree.create and skips cwd inference', async () => {
    reply(created())

    await run(`${CREATE_CHILD} --no-parent --json`, PARENT_SRC)

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith(
      'worktree.create',
      createParams('child', { noParent: true })
    )
  })

  it('prints a warning line in text mode when the port range is full', async () => {
    reply({ ...created(), portBlockWarning: 'port_range_exhausted' })

    await run(`${CREATE_CHILD} --no-parent`, PARENT_SRC)

    expect(stderr()).toContain('port range')
  })

  it('passes caller terminal handle through worktree.create with cwd fallback', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_parent'
    reply(listing(worktree()), created())

    await run(`${CREATE_CHILD} --json`)

    expect(callMock).toHaveBeenCalledTimes(2)
    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      createParams('child', {
        cwdParentWorktree: 'id:repo-1::/tmp/repo',
        callerTerminalHandle: 'term_parent',
        cliProvenanceRequest: { callerTerminalHandle: 'term_parent' }
      })
    )
  })

  it('marks every worktree.create as CLI-created even from an external shell', async () => {
    // Why: the sidebar badge/filter must catch hand-typed creates too, so the
    // provenance request is sent with no terminal handle rather than omitted.
    reply(created())

    await run(`${CREATE_CHILD} --no-parent --json`)

    expect(callMock).toHaveBeenCalledWith(
      'worktree.create',
      expect.objectContaining({ cliProvenanceRequest: {} })
    )
  })

  it('passes explicit activation through worktree.create', async () => {
    reply(listing(worktree()), { worktree: worktree('/tmp/repo/feature', 'feature') })

    await run('worktree create --repo id:repo-1 --name feature --activate --json')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      createParams('feature', {
        activate: true,
        navigation: 'host',
        cwdParentWorktree: 'id:repo-1::/tmp/repo'
      })
    )
  })

  it('opts into setup and activation when worktree.create runs hooks', async () => {
    reply(listing(worktree()), { worktree: worktree('/tmp/repo/feature', 'feature') })

    await run('worktree create --repo id:repo-1 --name feature --run-hooks --json')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.create',
      createParams('feature', {
        runHooks: true,
        activate: true,
        // CLI activation targets the host desktop.
        navigation: 'host',
        cwdParentWorktree: 'id:repo-1::/tmp/repo'
      })
    )
  })

  it('tells the user which --setup flag answers an undecided ask repo', async () => {
    callMock.mockRejectedValueOnce(
      rpcFailure({ code: 'runtime_error', message: 'Setup decision required for this repository' })
    )

    await run(`${CREATE_CHILD} --no-parent`)

    expect(stderr()).toBe(
      'Setup decision required for this repository\n' +
        'Next step: Pass --setup run to run the setup script, or --setup skip to create without it.'
    )
    expect(process.exitCode).toBe(1)
  })

  describe('from a worktree another host shares an id with', () => {
    const SSH_CALLER = {
      QUIRKY_ORCHESTRATION_COMPATIBILITY_HOST_KIND: 'ssh',
      QUIRKY_ORCHESTRATION_COMPATIBILITY_HOST_ID: 'box-b',
      QUIRKY_ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION: 'inc-1',
      QUIRKY_ORCHESTRATION_COMPATIBILITY_ATTACHMENT: 'att-1'
    }

    it('infers the repo while the parent stays the exact host-scoped identity', async () => {
      for (const [key, value] of Object.entries(SSH_CALLER)) {
        vi.stubEnv(key, value)
      }
      reply(
        listing(
          { ...worktree('/srv/app'), hostId: 'ssh:box-a', identity: { key: 'wt2:a' } },
          { ...worktree('/srv/app'), hostId: 'ssh:box-b', identity: { key: 'wt2:b' } }
        ),
        created('/srv/app-child')
      )

      await run('worktree create --name child --json', '/srv/app/src')

      expect(callMock).toHaveBeenNthCalledWith(
        2,
        'worktree.create',
        expect.objectContaining({
          repo: 'id:repo-1',
          repoHostId: 'ssh:box-b',
          cwdParentWorktree: 'identity:wt2:b'
        })
      )
    })
  })
})
