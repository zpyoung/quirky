import { describe, expect, it } from 'vitest'
import {
  callMock,
  listEnvironmentsMock,
  logged,
  loggedJson,
  reply,
  run,
  useCli
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'
import { COMMAND_SPECS } from './specs'

const TERMINAL_ROW = {
  handle: 'term_1',
  ptyId: 'pty-1',
  worktreeId: 'repo::/wt',
  worktreePath: '/wt',
  branch: 'main',
  tabId: 'tab-1',
  leafId: 'leaf-1',
  title: 'worker',
  connected: true,
  writable: true,
  lastOutputAt: null,
  preview: '',
  executionHostId: 'local'
}
const REMOTE_ROW = {
  ...TERMINAL_ROW,
  handle: 'term_remote',
  ptyId: 'ssh:box-1@@pty-7',
  worktreeId: 'repo-ssh::/remote/wt',
  worktreePath: '/remote/wt',
  executionHostId: 'ssh:box-1'
}

const terminalPage = (
  hostIds: string[],
  omittedHostIds: string[],
  terminals: unknown[] = [TERMINAL_ROW]
) => ({
  terminals,
  totalCount: terminals.length,
  truncated: false,
  hostScope: { hostIds, omittedHostIds }
})
const RUNTIME_GAPS = ['runtime:env-paired', 'runtime:env-retired']

describe('omittedHostIds selector annotation', () => {
  useCli()

  it('marks a stale runtime host that no caller can select', async () => {
    // Why: `omittedHostIds` is built from the runtime's own bookkeeping, so it names `runtime:`
    // ids for servers that are no longer paired. An agent looping over the list to complete a
    // partial listing hard-errors on those — 6 of 9 in the recorded QA run.
    pairRuntimeEnvironment(listEnvironmentsMock, 'env-paired', 'm4air')
    reply(terminalPage(['local'], RUNTIME_GAPS))

    await run('terminal list --json')

    const { hostScope } = loggedJson().result
    expect(hostScope.omittedHostIds).toEqual(['runtime:env-paired', 'runtime:env-retired'])
    expect(hostScope.omittedHostSelectors).toEqual([
      { hostId: 'runtime:env-paired', selector: '--environment m4air' },
      { hostId: 'runtime:env-retired', selector: null }
    ])
  })

  it('says which omitted hosts are not selectable in the human listing', async () => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'env-paired', 'm4air')
    reply(terminalPage(['local'], RUNTIME_GAPS))

    await run('terminal list')

    expect(logged()).toContain('runtime:env-paired (--environment m4air)')
    expect(logged()).toContain('runtime:env-retired (not selectable from this machine)')
  })

  it.each([
    ['terminal list', { terminals: [TERMINAL_ROW] }],
    ['worktree list', { worktrees: [] }],
    ['worktree ps', { worktrees: [] }]
  ])('only suggests flags that `%s` accepts', async (command, rows) => {
    // Why: `--host local` / `--host ssh:<id>` were suggested here, and the listing rejected
    // them as unknown flags, breaking the agent loop the annotation exists for (#29901).
    pairRuntimeEnvironment(listEnvironmentsMock, 'env-paired', 'm4air')
    reply({
      ...rows,
      totalCount: 1,
      truncated: false,
      hostScope: { hostIds: [], omittedHostIds: ['local', 'runtime:env-paired', 'ssh:box-1'] }
    })

    await run(`${command} --json`)

    const { omittedHostSelectors } = loggedJson().result.hostScope
    expect(omittedHostSelectors).toEqual([
      { hostId: 'local', selector: null },
      { hostId: 'runtime:env-paired', selector: '--environment m4air' },
      { hostId: 'ssh:box-1', selector: null }
    ])
    const spec = COMMAND_SPECS.find((candidate) => candidate.path.join(' ') === command)
    for (const { selector } of omittedHostSelectors) {
      if (selector) {
        expect(spec?.allowedFlags).toContain(selector.split(' ')[0].replace(/^--/, ''))
      }
    }
    // An SSH host is reached through the answering runtime, so no target lookup is needed.
    expect(callMock).toHaveBeenCalledTimes(1)
  })

  it('says this runtime reaches an omitted local or SSH host in the human listing', async () => {
    reply(terminalPage([], ['local', 'ssh:box-1']))

    await run('terminal list')

    expect(logged()).toContain('local (reached through this runtime; no flag selects it)')
    expect(logged()).toContain('ssh:box-1 (reached through this runtime; no flag selects it)')
    expect(logged()).not.toContain('--host')
  })

  it('never keeps a host id out of omittedHostIds', async () => {
    // Why: filtering the unreachable ones would shrink what the listing admits it did not cover.
    // The gap is real whether or not this machine can name the host that owns it.
    reply(terminalPage([], ['runtime:env-retired'], []))

    await run('terminal list --json')

    expect(loggedJson().result.hostScope.omittedHostIds).toEqual(['runtime:env-retired'])
  })

  it('costs no extra round trip when nothing was omitted', async () => {
    reply(terminalPage(['local'], []))

    await run('terminal list --json')

    expect(callMock).toHaveBeenCalledTimes(1)
  })
})

describe('quirky terminal list host scope', () => {
  useCli()

  it('keeps the execution host and scope in --json output', async () => {
    reply(terminalPage(['ssh:box-1'], ['local'], [REMOTE_ROW]))

    await run('terminal list --json')

    const { result } = loggedJson()
    expect(result.terminals[0].executionHostId).toBe('ssh:box-1')
    expect(result.hostScope).toEqual({
      hostIds: ['ssh:box-1'],
      omittedHostIds: ['local'],
      // `terminal list` takes no --host, so no flag reaches the answering runtime's own hosts
      // (#29901).
      omittedHostSelectors: [{ hostId: 'local', selector: null }]
    })
  })

  it('prints the execution host and scope in human output', async () => {
    reply(terminalPage(['ssh:box-1'], ['local'], [REMOTE_ROW]))

    await run('terminal list')

    expect(logged()).toContain('host=ssh:box-1')
    expect(logged()).toContain('scope: ssh:box-1')
    expect(logged()).toContain('not covered: local')
  })

  it('does not claim a local scope when the host never reported one', async () => {
    reply({ terminals: [], totalCount: 0, truncated: false })

    await run('terminal list')

    expect(logged()).toContain('scope: unverifiable')
    expect(logged()).not.toContain('scope: local')
  })
})

describe('worktree listings report their host coverage', () => {
  useCli()

  it('prints a host column and the scope line for `worktree list`', async () => {
    reply({
      worktrees: [
        {
          id: 'repo-ssh::/remote/wt',
          branch: 'main',
          path: '/remote/wt',
          hostId: 'ssh:box-1',
          displayName: 'remote',
          parentWorktreeId: null,
          childWorktreeIds: [],
          linkedIssue: null,
          comment: ''
        }
      ],
      totalCount: 521,
      truncated: true,
      hostScope: { hostIds: ['ssh:box-1'], omittedHostIds: ['runtime:env-retired'] }
    })

    await run('worktree list')

    expect(logged()).toContain('host=ssh:box-1')
    expect(logged()).toContain('scope: ssh:box-1')
    expect(logged()).toContain('runtime:env-retired (not selectable from this machine)')
    expect(logged()).toContain('truncated: showing 1 of 521')
  })

  it('does not claim a scope for `worktree ps` when the host reported none', async () => {
    reply({ worktrees: [], totalCount: 0, truncated: false })

    await run('worktree ps')

    expect(logged()).toContain('scope: unverifiable')
  })

  it('asks `worktree ps` for chat identity and prints a chat row as chat (engine)', async () => {
    const chatRow = {
      worktreeId: 'repo-1::/tmp/repo',
      repo: 'repo',
      branch: 'main',
      path: '/tmp/repo',
      hostId: 'local',
      liveTerminalCount: 1,
      hasAttachedPty: true,
      unread: false,
      agents: [{ paneKey: 'tab:leaf', state: 'working', agentType: 'chat', engine: 'claude' }]
    }
    const page = { worktrees: [chatRow], totalCount: 1, truncated: false }
    reply(page, structuredClone(page))

    await run('worktree ps')
    await run('worktree ps --json')

    expect(callMock).toHaveBeenCalledWith('worktree.ps', {
      limit: undefined,
      supportsChatProviderIdentity: true
    })
    expect(logged(0)).toContain('unread:no  chat (claude)')
    expect(loggedJson(1).result.worktrees[0].agents).toEqual(chatRow.agents)
  })
})
