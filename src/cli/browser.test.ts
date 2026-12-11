import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callMock = vi.fn()

vi.mock('./runtime-client', () => {
  class RuntimeClient {
    call = callMock
    getCliStatus = vi.fn()
    openQuirky = vi.fn()
  }

  class RuntimeClientError extends Error {
    readonly code: string

    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }

  class RuntimeRpcFailureError extends RuntimeClientError {
    readonly response: unknown

    constructor(response: unknown) {
      super('runtime_error', 'runtime_error')
      this.response = response
    }
  }

  return {
    RuntimeClient,
    RuntimeClientError,
    RuntimeRpcFailureError
  }
})

import { main } from './index'
import { RuntimeClientError } from './runtime-client'
import { buildWorktree, okFixture, queueFixtures, worktreeListFixture } from './test-fixtures'

describe('quirky cli browser page targeting', () => {
  beforeEach(() => {
    callMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  it('passes explicit page ids to snapshot without resolving the current worktree', async () => {
    queueFixtures(
      callMock,
      okFixture('req_snapshot', {
        browserPageId: 'page-1',
        snapshot: 'tree',
        refs: [],
        url: 'https://example.com',
        title: 'Example'
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['snapshot', '--page', 'page-1', '--json'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.snapshot', { page: 'page-1' })
  })

  it.each([
    { workspaceId: 'repo-1::/work/chat', hostId: 'local', selector: 'id:repo-1::/work/chat' },
    {
      workspaceId: 'repo-2::/work/chat',
      hostId: 'runtime:paired-host',
      selector: 'id:repo-2::/work/chat'
    },
    { workspaceId: 'folder:project-a', hostId: 'local', selector: 'folder:project-a' }
  ] as const)(
    'uses the running chat’s $workspaceId outside its workspace directory',
    async ({ workspaceId, hostId, selector }) => {
      vi.stubEnv('QUIRKY_AGENT_SESSION_ID', 'claude_5f0c8c1e_3b52_4f43_9d0e_6a3f1c2b7d4e')
      vi.spyOn(console, 'log').mockImplementation(() => {})
      callMock.mockImplementation(async (method) => {
        if (method === 'orchestration.callerShow') {
          return okFixture('caller', {
            caller: { quirkySessionId: 'quirky_session_id:chat', live: true, workspaceId }
          })
        }
        if (method === 'worktree.list') {
          return worktreeListFixture([
            { ...buildWorktree('/work/chat', 'work'), id: workspaceId, hostId }
          ])
        }
        return okFixture('browser', { tabs: [] })
      })
      await main(['tab', 'list', '--json'], '/tmp/outside')
      expect(callMock).toHaveBeenLastCalledWith('browser.tabList', { worktree: selector })
    }
  )

  it('uses authenticated party location on older hosts without a caller workspace field', async () => {
    vi.stubEnv('QUIRKY_AGENT_SESSION_ID', 'claude_5f0c8c1e_3b52_4f43_9d0e_6a3f1c2b7d4e')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const address = 'quirky_session_id:chat'
    queueFixtures(
      callMock,
      okFixture('caller', { caller: { quirkySessionId: address, live: true } }),
      okFixture('location', { location: { kind: 'chat', worktreeId: 'folder:project-a' } }),
      okFixture('browser', { tabs: [] })
    )
    await main(['tab', 'list', '--json'], '/tmp/outside')
    expect(callMock).toHaveBeenCalledWith('orchestration.partyLocation', { address })
    expect(callMock).toHaveBeenLastCalledWith('browser.tabList', { worktree: 'folder:project-a' })
  })

  it('refuses the browser default for an unknown chat and leaves explicit selectors alone', async () => {
    vi.stubEnv('QUIRKY_STRUCTURED_SESSION', '1')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await main(['tab', 'list'], '/tmp/outside')
    expect(error.mock.calls.flat().join(' ')).toContain('could not verify this chat’s workspace')
    expect(callMock).not.toHaveBeenCalled()

    callMock.mockResolvedValueOnce(okFixture('browser', { tabs: [] }))
    await main(['tab', 'list', '--worktree', 'folder:project-a', '--json'], '/tmp/outside')
    expect(callMock).toHaveBeenCalledExactlyOnceWith('browser.tabList', {
      worktree: 'folder:project-a'
    })
  })

  it('sends snapshot flags to the host and prints delta changes against the last tree', async () => {
    queueFixtures(
      callMock,
      okFixture('req_snapshot', {
        browserPageId: 'page-1',
        snapshot: {
          kind: 'delta',
          revision: 3,
          baseRevision: 2,
          treeChange: { startLine: 4, deleteCount: 2, lines: ['- button "Save" [ref=e9]'] }
        },
        url: 'https://example.com',
        title: 'Example'
      })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      [
        'snapshot',
        '--page',
        'page-1',
        '--interactive',
        '--depth',
        '3',
        '--selector',
        'form',
        '--delta'
      ],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledWith('browser.snapshot', {
      page: 'page-1',
      interactive: true,
      depth: 3,
      selector: 'form',
      delta: true
    })
    expect(log).toHaveBeenCalledWith(
      [
        'page: page-1',
        'Example — https://example.com',
        'revision 3: changes to revision 2; replace lines 5-6 with:',
        '- button "Save" [ref=e9]'
      ].join('\n')
    )
  })

  it('saves screenshots where the CLI runs and prints the path instead of base64', async () => {
    const screenshotDir = mkdtempSync(join(tmpdir(), 'quirky-browser-shot-'))
    vi.stubEnv('QUIRKY_BROWSER_SCREENSHOT_TMPDIR', screenshotDir)
    queueFixtures(
      callMock,
      okFixture('req_shot', { data: Buffer.from('png-bytes').toString('base64'), format: 'png' }),
      okFixture('req_unchanged', { data: '', format: 'png', changed: false })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    try {
      await main(['screenshot', '--page', 'page-1', '--json'], '/tmp/not-an-quirky-worktree')
      await main(['screenshot', '--page', 'page-1', '--if-changed'], '/tmp/not-an-quirky-worktree')

      const saved = JSON.parse(String(log.mock.calls[0][0])).result
      expect(saved.data).toBeUndefined()
      expect(saved.path).toBe(join(screenshotDir, 'req_shot-screenshot.png'))
      expect(readFileSync(saved.path, 'utf8')).toBe('png-bytes')
      expect(callMock).toHaveBeenLastCalledWith('browser.screenshot', {
        page: 'page-1',
        ifChanged: true
      })
      expect(log).toHaveBeenLastCalledWith(
        'Screenshot unchanged since the last --if-changed capture; nothing saved'
      )
    } finally {
      rmSync(screenshotDir, { recursive: true, force: true })
    }
  })

  it('resolves current worktree only when --page is combined with --worktree current', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([buildWorktree('/tmp/repo/feature', 'feature/foo')]),
      okFixture('req_snapshot', {
        browserPageId: 'page-1',
        snapshot: 'tree',
        refs: [],
        url: 'https://example.com',
        title: 'Example'
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['snapshot', '--page', 'page-1', '--worktree', 'current', '--json'],
      '/tmp/repo/feature/src'
    )

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.list', { limit: 10_000 })
    expect(callMock).toHaveBeenNthCalledWith(2, 'browser.snapshot', {
      page: 'page-1',
      worktree: 'id:repo::/tmp/repo/feature'
    })
  })

  it('passes page-targeted tab switches through without auto-scoping to the current worktree', async () => {
    queueFixtures(callMock, okFixture('req_switch', { switched: 2, browserPageId: 'page-2' }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'switch', '--page', 'page-2', '--json'], '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabSwitch', {
      index: undefined,
      page: 'page-2'
    })
  })

  it('still resolves the current worktree when tab switch --page is combined with --worktree current', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([buildWorktree('/tmp/repo/feature', 'feature/foo')]),
      okFixture('req_switch', { switched: 2, browserPageId: 'page-2' })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'switch', '--page', 'page-2', '--worktree', 'current', '--json'],
      '/tmp/repo/feature/src'
    )

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.list', { limit: 10_000 })
    expect(callMock).toHaveBeenNthCalledWith(2, 'browser.tabSwitch', {
      index: undefined,
      page: 'page-2',
      worktree: 'id:repo::/tmp/repo/feature'
    })
  })

  it('passes focus: true through to browser.tabSwitch when --focus is set', async () => {
    queueFixtures(callMock, okFixture('req_switch', { switched: 1, browserPageId: 'page-1' }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'switch', '--page', 'page-1', '--focus', '--json'], '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabSwitch', {
      index: undefined,
      page: 'page-1',
      focus: true
    })
  })

  it('omits focus from the payload when --focus is absent', async () => {
    queueFixtures(callMock, okFixture('req_switch', { switched: 1, browserPageId: 'page-1' }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'switch', '--page', 'page-1', '--json'], '/tmp/repo/feature/src')

    expect(callMock).toHaveBeenCalledTimes(1)
    const call = callMock.mock.calls[0]
    expect(call[0]).toBe('browser.tabSwitch')
    expect(call[1]).not.toHaveProperty('focus')
  })

  it('passes explicit profile ids to tab create', async () => {
    queueFixtures(callMock, okFixture('req_create', { browserPageId: 'page-3' }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      [
        'tab',
        'create',
        '--url',
        'https://example.com',
        '--profile',
        'work',
        '--worktree',
        'all',
        '--json'
      ],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith(
      'browser.tabCreate',
      {
        url: 'https://example.com',
        worktree: undefined,
        profileId: 'work'
      },
      { timeoutMs: 60_000 }
    )
  })

  it('asks for a split beside the calling terminal tab with --split', async () => {
    vi.stubEnv('QUIRKY_TAB_ID', 'terminal-tab-1')
    queueFixtures(callMock, okFixture('req_create', { browserPageId: 'page-4' }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'create', '--url', 'https://example.com', '--split', 'right', '--worktree', 'all'],
      '/tmp/not-a-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledWith(
      'browser.tabCreate',
      {
        url: 'https://example.com',
        worktree: undefined,
        profileId: undefined,
        split: 'right',
        splitFromTabId: 'terminal-tab-1'
      },
      { timeoutMs: 60_000 }
    )
    vi.unstubAllEnvs()
  })

  it('leaves the caller tab out of a plain tab create', async () => {
    vi.stubEnv('QUIRKY_TAB_ID', 'terminal-tab-1')
    queueFixtures(callMock, okFixture('req_create', { browserPageId: 'page-5' }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'create', '--worktree', 'all'], '/tmp/not-a-quirky-worktree')

    expect(callMock.mock.calls[0][1]).not.toHaveProperty('split')
    expect(callMock.mock.calls[0][1]).not.toHaveProperty('splitFromTabId')
    vi.unstubAllEnvs()
  })

  it('rejects an unknown --split direction before calling the runtime', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(['tab', 'create', '--split', 'sideways'], '/tmp/not-a-quirky-worktree')

    expect(callMock).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith('--split must be right, left, down, or up')
  })

  it('does not silently turn --headless into a normal desktop tab on older runtimes', async () => {
    queueFixtures(callMock, okFixture('req_status', { capabilities: [] }))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(['tab', 'create', '--headless', '--worktree', 'all'], '/tmp')

    expect(callMock).toHaveBeenCalledExactlyOnceWith('status.get')
    expect(error).toHaveBeenCalledWith('This Quirky host does not have a headless browser.')
  })

  it('rejects --split with no direction instead of opening a plain tab', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(['tab', 'create', '--split='], '/tmp/not-a-quirky-worktree')

    expect(callMock).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith('Missing value for --split')
  })

  it('opens browser-launch URLs on the client hosting the current worktree', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([buildWorktree('/tmp/repo/feature', 'feature/foo')]),
      okFixture('req_open_url', { browserPageId: 'page-local' })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['open-url', '--url', 'https://example.com/login', '--json'], '/tmp/repo/feature')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'browser.openUrl',
      {
        url: 'https://example.com/login',
        worktree: 'id:repo::/tmp/repo/feature'
      },
      { timeoutMs: 60_000 }
    )
  })

  it('prints a terminal-safe URL if Quirky cannot open the browser', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([buildWorktree('/tmp/repo/feature', 'feature/foo')])
    )
    callMock.mockRejectedValueOnce(new RuntimeClientError('browser_error', 'No browser host'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(['open-url', '--url', 'https://example.com/\x1b[0m\nlogin'], '/tmp/repo/feature')

    expect(error).toHaveBeenCalledWith(
      'No browser host\nOpen it in a browser yourself: https://example.com/\\x1b[0m\\x0alogin'
    )
  })

  it('passes tab profile updates through by page id', async () => {
    queueFixtures(
      callMock,
      okFixture('req_set_profile', {
        browserPageId: 'page-2',
        profileId: 'work',
        profileLabel: 'Work'
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'set', '--page', 'page-2', '--profile', 'work', '--json'],
      '/tmp/repo/feature/src'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabSetProfile', {
      page: 'page-2',
      profileId: 'work'
    })
  })

  it('shows tab profile labels in text mode when requested', async () => {
    queueFixtures(
      callMock,
      okFixture('req_list', {
        tabs: [
          {
            browserPageId: 'page-1',
            index: 0,
            url: 'https://example.com',
            title: 'Example',
            active: true,
            profileId: 'default',
            profileLabel: 'Default'
          },
          {
            browserPageId: 'page-2',
            index: 1,
            url: 'https://mail.example.com',
            title: 'Mail',
            active: false,
            profileId: 'work',
            profileLabel: 'Work'
          }
        ]
      })
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'list', '--show-profile', '--worktree', 'all'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabList', { worktree: undefined })
    expect(logSpy).toHaveBeenCalledWith(
      '* [0] page-1  Example — https://example.com  [Default]\n' +
        '  [1] page-2  Mail — https://mail.example.com  [Work]'
    )
  })

  it('shows a single tab by page id', async () => {
    queueFixtures(
      callMock,
      okFixture('req_tab_show', {
        tab: {
          browserPageId: 'page-1',
          index: 0,
          url: 'https://example.com',
          title: 'Example',
          active: true,
          worktreeId: 'repo::/tmp/repo/feature',
          profileId: 'work',
          profileLabel: 'Work'
        }
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'show', '--page', 'page-1', '--json'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabShow', { page: 'page-1' })
  })

  it('resolves the current tab in a worktree', async () => {
    queueFixtures(
      callMock,
      okFixture('req_tab_current', {
        tab: {
          browserPageId: 'page-2',
          index: 1,
          url: 'https://mail.example.com',
          title: 'Mail',
          active: true,
          worktreeId: 'repo::/tmp/repo/feature',
          profileId: 'default',
          profileLabel: 'Default'
        }
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'current', '--worktree', 'all', '--json'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabCurrent', { worktree: undefined })
  })
})

describe('quirky cli browser identity', () => {
  beforeEach(() => {
    callMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('gets the host identity only after capability negotiation', async () => {
    queueFixtures(
      callMock,
      okFixture('status', { capabilities: ['browser.identity.v1'] }),
      okFixture('identity', {
        identity: {
          state: 'valid',
          appliedMode: 'clean',
          configuredMode: 'native',
          explicitSelection: true,
          migrationNoticePending: false,
          restartRequired: true
        },
        migrationNotice: null
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['browser', 'identity', 'get', '--json'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenNthCalledWith(1, 'status.get')
    expect(callMock).toHaveBeenNthCalledWith(2, 'browser.identity.get')
  })

  it('sets the host identity through the runtime writer', async () => {
    queueFixtures(
      callMock,
      okFixture('status', { capabilities: ['browser.identity.v1'] }),
      okFixture('identity', {
        ok: true,
        identity: {
          state: 'valid',
          appliedMode: 'clean',
          configuredMode: 'native',
          explicitSelection: true,
          migrationNoticePending: false,
          restartRequired: true
        }
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['browser', 'identity', 'set', '--mode', 'native', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenNthCalledWith(2, 'browser.identity.set', { mode: 'native' })
  })

  it('refuses an older runtime instead of guessing at identity support', async () => {
    queueFixtures(callMock, okFixture('status', { capabilities: [] }))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(['browser', 'identity', 'get'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Update or restart Quirky'))
  })
})

describe('quirky cli browser profile management', () => {
  beforeEach(() => {
    callMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the profile bound to a tab', async () => {
    queueFixtures(
      callMock,
      okFixture('req_profile_show', {
        browserPageId: 'page-2',
        worktreeId: 'repo::/tmp/repo/feature',
        profileId: 'work',
        profileLabel: 'Work'
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'show', '--page', 'page-2', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabProfileShow', { page: 'page-2' })
  })

  it('switches a tab back to the default profile', async () => {
    queueFixtures(
      callMock,
      okFixture('req_profile_default', {
        browserPageId: 'page-2',
        profileId: 'default',
        profileLabel: 'Default'
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'use-default', '--page', 'page-2', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabSetProfile', {
      page: 'page-2',
      profileId: 'default'
    })
  })

  it('clones a tab into a different profile', async () => {
    queueFixtures(
      callMock,
      okFixture('req_profile_clone', {
        browserPageId: 'page-9',
        sourceBrowserPageId: 'page-2',
        profileId: 'work',
        profileLabel: 'Work'
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'clone', '--page', 'page-2', '--profile', 'work', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.tabProfileClone', {
      page: 'page-2',
      profileId: 'work'
    })
  })
})

describe('quirky cli browser tab profiles', () => {
  beforeEach(() => {
    callMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reports an empty browser tab profile list with a friendly message', async () => {
    queueFixtures(callMock, okFixture('req_profiles', { profiles: [] }))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'profile', 'list'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.profileList')
    expect(logSpy).toHaveBeenCalledWith('No browser profiles found.')
  })

  it('creates isolated browser tab profiles by default', async () => {
    queueFixtures(
      callMock,
      okFixture('req_profile_create', {
        profile: {
          id: 'work',
          scope: 'isolated',
          label: 'Work',
          partition: 'persist:quirky-browser-session-work'
        }
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'create', '--label', 'Work', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.profileCreate', {
      label: 'Work',
      scope: 'isolated'
    })
  })

  it('forwards --scope imported through to the runtime', async () => {
    queueFixtures(
      callMock,
      okFixture('req_profile_create', {
        profile: {
          id: 'imp',
          scope: 'imported',
          label: 'From Chrome',
          partition: 'persist:quirky-browser-session-imp'
        }
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'create', '--label', 'From Chrome', '--scope', 'imported', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledWith('browser.profileCreate', {
      label: 'From Chrome',
      scope: 'imported'
    })
  })

  it('rejects unknown --scope values instead of silently defaulting to isolated', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'create', '--label', 'Work', '--scope', 'isloated'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith('--scope must be "isolated" or "imported"')
  })

  it('surfaces a runtime error if the registry refuses to create a profile', async () => {
    queueFixtures(callMock, okFixture('req_profile_create', { profile: null }))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(['tab', 'profile', 'create', '--label', 'Bogus'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to create browser profile (label=Bogus, scope=isolated)'
    )
  })

  it('deletes browser tab profiles by id', async () => {
    queueFixtures(callMock, okFixture('req_profile_delete', { deleted: true, profileId: 'work' }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['tab', 'profile', 'delete', '--profile', 'work', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('browser.profileDelete', { profileId: 'work' })
  })

  it('reports a not-deleted profile in text mode without throwing', async () => {
    queueFixtures(
      callMock,
      okFixture('req_profile_delete', { deleted: false, profileId: 'default' })
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tab', 'profile', 'delete', '--profile', 'default'], '/tmp/not-an-quirky-worktree')

    expect(callMock).toHaveBeenCalledWith('browser.profileDelete', { profileId: 'default' })
    expect(logSpy).toHaveBeenCalledWith('Profile default was not deleted')
  })
})

describe('quirky cli browser cookies', () => {
  beforeEach(() => {
    callMock.mockReset()
    process.exitCode = undefined
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('passes a finite non-negative cookie expiry through as a number', async () => {
    queueFixtures(callMock, okFixture('req_cookie', { success: true }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      [
        'cookie',
        'set',
        '--name',
        'sid',
        '--value',
        'x',
        '--expires',
        '0',
        '--worktree',
        'all',
        '--json'
      ],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledWith('browser.cookie.set', {
      name: 'sid',
      value: 'x',
      expires: 0,
      worktree: undefined
    })
  })

  it.each(['not-a-number', 'Infinity', '-1'])(
    'rejects invalid cookie expiry value %s before RPC dispatch',
    async (expires) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const priorExitCode = process.exitCode

      await main(
        ['cookie', 'set', '--name', 'sid', '--value', 'x', '--expires', expires],
        '/tmp/not-an-quirky-worktree'
      )

      expect(callMock).not.toHaveBeenCalled()
      expect(errorSpy.mock.calls.flat().join('\n')).toContain(`Invalid --expires value: ${expires}`)
      expect(process.exitCode).toBe(2)

      process.exitCode = priorExitCode
    }
  )

  it('rejects --expires without a value before RPC dispatch', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const priorExitCode = process.exitCode

    await main(
      ['cookie', 'set', '--name', 'sid', '--value', 'x', '--expires'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).not.toHaveBeenCalled()
    expect(errorSpy.mock.calls.flat().join('\n')).toContain('Missing value for --expires.')
    expect(process.exitCode).toBe(2)

    process.exitCode = priorExitCode
  })
})

describe('quirky cli browser waits and viewport flags', () => {
  beforeEach(() => {
    callMock.mockReset()
    process.exitCode = undefined
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('gives selector waits an explicit RPC timeout budget', async () => {
    queueFixtures(callMock, okFixture('req_wait', { ok: true }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['wait', '--selector', '#ready', '--worktree', 'all', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledWith(
      'browser.wait',
      {
        selector: '#ready',
        timeout: undefined,
        text: undefined,
        url: undefined,
        load: undefined,
        fn: undefined,
        state: undefined,
        worktree: undefined
      },
      { timeoutMs: 60_000 }
    )
  })

  it('extends selector wait RPC timeout when the user passes --timeout', async () => {
    queueFixtures(callMock, okFixture('req_wait', { ok: true }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['wait', '--selector', '#ready', '--timeout', '45000', '--worktree', 'all', '--json'],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledWith(
      'browser.wait',
      {
        selector: '#ready',
        timeout: 45000,
        text: undefined,
        url: undefined,
        load: undefined,
        fn: undefined,
        state: undefined,
        worktree: undefined
      },
      { timeoutMs: 75000 }
    )
  })

  it('does not tell users Quirky is down for a generic runtime timeout', async () => {
    callMock.mockRejectedValueOnce(
      new RuntimeClientError(
        'runtime_timeout',
        'Timed out waiting for the Quirky runtime to respond.'
      )
    )
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await main(['wait', '--selector', '#ready', '--worktree', 'all'], '/tmp/not-an-quirky-worktree')

    expect(errorSpy).toHaveBeenCalledWith('Timed out waiting for the Quirky runtime to respond.')
  })

  it('passes the mobile viewport flag through to browser.viewport', async () => {
    queueFixtures(
      callMock,
      okFixture('req_viewport', {
        width: 375,
        height: 812,
        deviceScaleFactor: 2,
        mobile: true
      })
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      [
        'viewport',
        '--width',
        '375',
        '--height',
        '812',
        '--scale',
        '2',
        '--mobile',
        '--worktree',
        'all',
        '--json'
      ],
      '/tmp/not-an-quirky-worktree'
    )

    expect(callMock).toHaveBeenCalledWith('browser.viewport', {
      width: 375,
      height: 812,
      deviceScaleFactor: 2,
      mobile: true,
      worktree: undefined
    })
  })
})

describe('quirky cli browser extensions', () => {
  beforeEach(() => {
    callMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reports extensions in the selected profile with the native load status', async () => {
    const id = 'abcdefghijklmnopabcdefghijklmnop'
    queueFixtures(
      callMock,
      okFixture('extension-list', {
        profileId: 'work',
        extensions: [{ id, name: 'Fixture', version: '1.2', enabled: true, loadFailed: true }]
      })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await main(['extension', 'list', '--profile', 'work'], '/tmp/outside-quirky')
    expect(callMock).toHaveBeenCalledWith('browser.extensionList', { profileId: 'work' })
    expect(log).toHaveBeenCalledWith(`${id}\tFixture\t1.2\tfailed`)
  })

  it('reports partial reload failures instead of claiming every browser session reloaded', async () => {
    const id = 'abcdefghijklmnopabcdefghijklmnop'
    queueFixtures(
      callMock,
      okFixture('extension-reload', { extensionId: id, reloaded: 1, failed: 1 })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await main(['extension', 'reload', '--extension-id', id], '/tmp/outside-quirky')
    expect(callMock).toHaveBeenCalledWith('browser.extensionReload', { extensionId: id })
    expect(log).toHaveBeenCalledWith(`Extension ${id}: 1 reloaded, 1 failed.`)
  })
})
