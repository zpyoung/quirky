import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import { BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES } from '../../../shared/browser-client-hosting-eligibility'
import * as clientCreationActionPolicy from './client-creation-action-policy'
import {
  canOpenWorkspaceBrowserTabOnRuntime,
  canOpenWorkspaceBrowserTabOnSsh,
  openWorkspaceBrowserTab
} from './workspace-browser-tab-open'

function createBrowserTabMock() {
  return vi.fn((_worktreeId: string, _url: string, _options: Record<string, unknown>) => ({
    activePageId: 'page-1'
  }))
}

const mocks = vi.hoisted(() => ({
  createRemote: vi.fn(),
  getState: vi.fn(),
  pairedWeb: false,
  state: {} as Record<string, unknown>
}))

vi.mock('@/store', () => ({
  useAppStore: { getState: () => mocks.getState() }
}))

vi.mock('@/runtime/web-runtime-browser-creation', () => ({
  createWebRuntimeSessionBrowserTab: (...args: unknown[]) => mocks.createRemote(...args)
}))

vi.mock('./desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => mocks.pairedWeb
}))

const WORKSPACE_ID = 'repo-1::/repo/worktree'

function ownerState(hostId?: string, runtimeOwnerEnvironmentId?: string): Record<string, unknown> {
  return {
    worktreesByRepo: {
      'repo-1': [
        {
          id: WORKSPACE_ID,
          repoId: 'repo-1',
          ...(hostId ? { hostId } : {}),
          ...(runtimeOwnerEnvironmentId ? { runtimeOwnerEnvironmentId } : {})
        }
      ]
    }
  }
}

function browserCapableRuntime(environmentId: string): Record<string, unknown> {
  return {
    runtimeStatusByEnvironmentId: new Map([
      [
        environmentId,
        { status: { capabilities: [BROWSER_SCREENCAST_RUNTIME_CAPABILITY] }, checkedAt: 1 }
      ]
    ])
  }
}

beforeEach(() => {
  mocks.createRemote.mockReset().mockResolvedValue(true)
  mocks.getState.mockReset().mockImplementation(() => mocks.state)
  mocks.pairedWeb = false
  mocks.state = {}
})

describe('openWorkspaceBrowserTab', () => {
  it('opens client-owned searches with a safe title and the desktop default profile', async () => {
    const createBrowserTab = createBrowserTabMock()
    const sshHost = toSshExecutionHostId('ssh-target')
    mocks.state = {
      ...ownerState(sshHost),
      createBrowserTab,
      settings: { browserDefaultProfileIdByHostId: { local: 'local-profile' } }
    }

    expect(canOpenWorkspaceBrowserTabOnSsh(mocks.state as never, WORKSPACE_ID, 'ssh-target')).toBe(
      true
    )

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      targetGroupId: 'group-1',
      url: 'https://www.google.com/search?q=private%20query',
      intent: { kind: 'search', engine: 'google' },
      expectedSshConnectionId: 'ssh-target'
    })

    expect(createBrowserTab).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'https://www.google.com/search?q=private%20query',
      {
        activate: true,
        browserRuntimeEnvironmentId: null,
        executionHostId: 'ssh:ssh-target',
        focusAddressBar: false,
        sessionProfileId: 'local-profile',
        targetGroupId: 'group-1',
        title: 'Search Google'
      }
    )
    expect(mocks.createRemote).not.toHaveBeenCalled()
  })

  it('creates a client tab without activating it when requested', async () => {
    const createBrowserTab = createBrowserTabMock()
    const sshHost = toSshExecutionHostId('ssh-target')
    mocks.state = {
      ...ownerState(sshHost),
      createBrowserTab
    }

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'https://github.com/acme/quirky/pull/456',
      afterTabId: 'source-unified-tab',
      intent: { kind: 'url' },
      focusOnCreate: false,
      selectWorktree: false
    })

    expect(createBrowserTab).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'https://github.com/acme/quirky/pull/456',
      expect.objectContaining({ activate: false, afterTabId: 'source-unified-tab' })
    )
  })

  it('fails closed when the asserted SSH browser route is opted out or belongs to another host', async () => {
    const sshHost = toSshExecutionHostId('ssh-target')
    mocks.state = {
      ...ownerState(sshHost),
      settings: { browserSshWorkspaceRoutingDisabledTargetIds: ['ssh-target'] },
      createBrowserTab: createBrowserTabMock()
    }

    expect(canOpenWorkspaceBrowserTabOnSsh(mocks.state as never, WORKSPACE_ID, 'ssh-target')).toBe(
      false
    )
    expect(canOpenWorkspaceBrowserTabOnSsh(mocks.state as never, WORKSPACE_ID, 'ssh-other')).toBe(
      false
    )
    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'http://0.0.0.0:8000/',
        intent: { kind: 'url' },
        expectedSshConnectionId: 'ssh-target'
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  it('surfaces the opening workspace and titles runtime-owned URL tabs by target', async () => {
    const createBrowserTab = createBrowserTabMock()
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab
    }

    expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.state as never, WORKSPACE_ID, 'hub-a')).toBe(
      true
    )

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'https://example.com/docs?token=secret',
      targetGroupId: 'group-1',
      intent: { kind: 'url' }
    })

    expect(mocks.createRemote).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: WORKSPACE_ID,
        environmentId: 'hub-a',
        url: 'https://example.com/docs?token=secret',
        targetGroupId: 'group-1',
        clientTargetGroupId: 'group-1',
        selectWorktree: true,
        stagedTitle: 'example.com/docs',
        stagedFocusAddressBar: false,
        failureLogMode: 'operation-only'
      })
    )
    expect(createBrowserTab).not.toHaveBeenCalled()
  })

  it('stages a runtime tab without selecting the worktree or focusing the browser', async () => {
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab: createBrowserTabMock()
    }

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'https://gitlab.com/acme/quirky/-/merge_requests/77',
      afterTabId: 'source-unified-tab',
      intent: { kind: 'url' },
      focusOnCreate: false,
      selectWorktree: false
    })

    expect(mocks.createRemote).toHaveBeenCalledWith(
      expect.objectContaining({
        clientAfterTabId: 'source-unified-tab',
        focusOnCreate: false,
        selectWorktree: false,
        url: 'https://gitlab.com/acme/quirky/-/merge_requests/77'
      })
    )
  })

  it('waits for host registration before reconciling an asserted runtime link', async () => {
    const createBrowserTab = createBrowserTabMock()
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab
    }
    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'https://example.com/pinned',
      intent: { kind: 'url' },
      expectedRuntimeEnvironmentId: 'hub-a'
    })

    expect(mocks.createRemote).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: 'hub-a',
        waitForRegistration: true,
        worktreeId: WORKSPACE_ID
      })
    )
    expect(createBrowserTab).not.toHaveBeenCalled()
  })

  it('keeps an asserted runtime link on its owner when policy selects the local client', async () => {
    const createBrowserTab = createBrowserTabMock()
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab
    }
    const policySpy = vi
      .spyOn(clientCreationActionPolicy, 'getClientCreationActionPolicy')
      .mockReturnValue({
        'managed-browser': { state: 'enabled', provider: 'local-client' },
        'mobile-emulator': { state: 'enabled', provider: 'local-client' }
      })

    try {
      await openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'https://example.com/pinned',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: 'hub-a'
      })

      expect(mocks.createRemote).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: 'hub-a',
          waitForRegistration: true,
          worktreeId: WORKSPACE_ID
        })
      )
      expect(createBrowserTab).not.toHaveBeenCalled()
    } finally {
      policySpy.mockRestore()
    }
  })

  it('forwards an explicit server placement for owner-pinned remote panes', async () => {
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab: createBrowserTabMock()
    }

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'https://example.com/pinned',
      intent: { kind: 'url' },
      expectedRuntimeEnvironmentId: 'hub-a',
      placementPreference: 'server'
    })

    expect(mocks.createRemote).toHaveBeenCalledWith(
      expect.objectContaining({ placementPreference: 'server' })
    )
  })

  it('fails closed when the workspace route swaps away from the pane runtime before opening', async () => {
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab: createBrowserTabMock()
    }
    const paneRuntimeEnvironmentId = 'hub-a'

    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-b')),
      ...browserCapableRuntime('hub-b'),
      createBrowserTab: createBrowserTabMock()
    }

    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'https://example.com/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: paneRuntimeEnvironmentId
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.createRemote).not.toHaveBeenCalled()
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  it('fails closed for a blank asserted runtime owner', async () => {
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab: createBrowserTabMock()
    }

    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'https://example.com/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: '   '
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.createRemote).not.toHaveBeenCalled()
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  it('routes an asserted paired-HUB SSH owner through that runtime', async () => {
    const sshHost = toSshExecutionHostId('ssh-target')
    mocks.state = {
      ...ownerState(sshHost, 'hub-a'),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab: createBrowserTabMock()
    }

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'http://localhost:3000/',
      intent: { kind: 'url' },
      expectedRuntimeEnvironmentId: 'hub-a'
    })

    expect(mocks.createRemote).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'hub-a', worktreeId: WORKSPACE_ID })
    )
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  it('does not fall back to a client browser for an incapable asserted runtime', async () => {
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      createBrowserTab: createBrowserTabMock()
    }

    expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.state as never, WORKSPACE_ID, 'hub-a')).toBe(
      false
    )
    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'https://example.com/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: 'hub-a'
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.createRemote).not.toHaveBeenCalled()
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  it.each(['runtime', 'ssh'] as const)(
    'rejects another owner for an opted-in %s preview client provider',
    async (kind) => {
      const hostId =
        kind === 'runtime' ? toRuntimeExecutionHostId('source') : toSshExecutionHostId('source')
      const createBrowserTab = createBrowserTabMock()
      mocks.state = {
        ...ownerState(hostId),
        settings: { browserSshWorkspaceRoutingEnabled: false },
        createBrowserTab
      }
      const request = {
        workspaceId: WORKSPACE_ID,
        url: 'https://example.com/',
        intent: { kind: 'url' as const },
        allowClientBrowserFallback: true
      }
      const expectedOwner = (id: string) =>
        kind === 'runtime' ? { expectedRuntimeEnvironmentId: id } : { expectedSshConnectionId: id }

      await expect(
        openWorkspaceBrowserTab({ ...request, ...expectedOwner('other') })
      ).rejects.toThrow('Unable to open URL.')
      expect(createBrowserTab).not.toHaveBeenCalled()
      expect(mocks.createRemote).not.toHaveBeenCalled()
    }
  )

  it.each([false, true])(
    'does not fall back to a client browser when asserted runtime creation fails (client provider opt-in %s)',
    async (allowClientBrowserFallback) => {
      mocks.state = {
        ...ownerState(toRuntimeExecutionHostId('hub-a')),
        ...browserCapableRuntime('hub-a'),
        createBrowserTab: createBrowserTabMock()
      }
      mocks.createRemote.mockResolvedValue(false)

      await expect(
        openWorkspaceBrowserTab({
          workspaceId: WORKSPACE_ID,
          url: 'https://example.com/',
          intent: { kind: 'url' },
          expectedRuntimeEnvironmentId: 'hub-a',
          allowClientBrowserFallback
        })
      ).rejects.toThrow('Unable to open URL.')
      expect(mocks.createRemote).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: 'hub-a' })
      )
      expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
    }
  )

  it('does not route an asserted floating-terminal source to either runtime or local browser', async () => {
    const createBrowserTab = createBrowserTabMock()
    mocks.state = {
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      activeWorkspaceExecutionHostId: toRuntimeExecutionHostId('hub-a'),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab
    }

    expect(
      canOpenWorkspaceBrowserTabOnRuntime(
        mocks.state as never,
        FLOATING_TERMINAL_WORKTREE_ID,
        'hub-a'
      )
    ).toBe(false)

    await expect(
      openWorkspaceBrowserTab({
        workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
        url: 'http://localhost:3000/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: 'hub-a'
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.createRemote).not.toHaveBeenCalled()
    expect(createBrowserTab).not.toHaveBeenCalled()
  })

  it('keeps runtime browser actions unavailable in a paired-web floating workspace', async () => {
    mocks.pairedWeb = true
    mocks.state = {
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      activeWorkspaceExecutionHostId: toRuntimeExecutionHostId('hub-a'),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab: createBrowserTabMock()
    }

    expect(
      canOpenWorkspaceBrowserTabOnRuntime(
        mocks.state as never,
        FLOATING_TERMINAL_WORKTREE_ID,
        'hub-a'
      )
    ).toBe(false)
    await expect(
      openWorkspaceBrowserTab({
        workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
        url: 'http://localhost:3000/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: 'hub-a'
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.createRemote).not.toHaveBeenCalled()
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  // Two dev servers on one host must not share a tab title.
  it('keeps the port in local-dev tab titles', async () => {
    const createBrowserTab = createBrowserTabMock()
    mocks.state = {
      ...ownerState(LOCAL_EXECUTION_HOST_ID),
      createBrowserTab
    }

    for (const url of ['http://localhost:3000/', 'http://localhost:5173/app']) {
      await openWorkspaceBrowserTab({ workspaceId: WORKSPACE_ID, url, intent: { kind: 'url' } })
    }

    expect(createBrowserTab.mock.calls.map((call) => call[2].title)).toEqual([
      'localhost:3000',
      'localhost:5173/app'
    ])
  })

  it('uses the desktop provider when the runtime cannot stream browsers', async () => {
    const createBrowserTab = createBrowserTabMock()
    const sshHost = toSshExecutionHostId('ssh-target')
    mocks.state = {
      ...ownerState(sshHost, 'hub-a'),
      createBrowserTab,
      settings: { browserDefaultProfileIdByHostId: { local: 'local-profile' } }
    }
    mocks.createRemote.mockResolvedValue(false)

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'https://www.google.com/search?q=hooks',
      intent: { kind: 'search', engine: 'google' }
    })

    expect(mocks.createRemote).not.toHaveBeenCalled()
    expect(createBrowserTab).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'https://www.google.com/search?q=hooks',
      expect.objectContaining({ sessionProfileId: 'local-profile', title: 'Search Google' })
    )
  })

  it.each([true, false])(
    'opens an asserted runtime link through desktop hosting without screencast (desktop preferred: %s)',
    async (desktopPreferred) => {
      mocks.state = {
        ...ownerState(toRuntimeExecutionHostId('hub-a')),
        settings: { browserClientHostedRemoteEnabled: desktopPreferred },
        runtimeStatusByEnvironmentId: new Map([
          ['hub-a', { status: { capabilities: [...BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES] } }]
        ]),
        createBrowserTab: vi.fn()
      }

      expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.getState(), WORKSPACE_ID, 'hub-a')).toBe(
        true
      )
      await openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'http://localhost:3000/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: 'hub-a'
      })

      expect(mocks.createRemote).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: 'hub-a', waitForRegistration: true })
      )
      expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['an older peer lacks capabilities', undefined, false],
    [
      'a peer lacks a hosting capability',
      BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES.slice(1),
      false
    ],
    ['the viewing client is paired web', [...BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES], true]
  ])('refuses an asserted runtime link when %s', async (_label, capabilities, pairedWeb) => {
    mocks.pairedWeb = pairedWeb
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      runtimeStatusByEnvironmentId: new Map([['hub-a', { status: { capabilities } }]]),
      createBrowserTab: vi.fn()
    }

    expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.getState(), WORKSPACE_ID, 'hub-a')).toBe(false)
    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'http://localhost:3000/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: 'hub-a'
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.createRemote).not.toHaveBeenCalled()
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  it('does not fall back locally when the runtime create outcome is unknown', async () => {
    const createBrowserTab = createBrowserTabMock()
    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab
    }
    mocks.createRemote.mockRejectedValue(new Error('create outcome unknown'))

    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'https://example.com/',
        intent: { kind: 'url' }
      })
    ).rejects.toThrow('Unable to open URL.')

    expect(createBrowserTab).not.toHaveBeenCalled()
  })

  it('fails closed for invalid targets, unresolved owners and rejected remote creates', async () => {
    const secretUrl = 'https://example.com/?q=secret-value'
    const request = {
      workspaceId: WORKSPACE_ID,
      url: secretUrl,
      intent: { kind: 'search' as const, engine: 'kagi' as const }
    }
    mocks.state = {}
    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'file:///secret',
        intent: { kind: 'url' }
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.getState).not.toHaveBeenCalled()

    await expect(openWorkspaceBrowserTab(request)).rejects.toMatchObject({
      message: 'Unable to search with Kagi.',
      details: { kind: 'computer-not-found' }
    })
    expect(mocks.createRemote).not.toHaveBeenCalled()

    for (const state of [
      ownerState('not-a-host', 'hub-a'),
      ownerState(toRuntimeExecutionHostId('hub-b'), 'hub-a')
    ]) {
      mocks.state = state
      await expect(openWorkspaceBrowserTab(request)).rejects.toThrow('Unable to search with Kagi.')
    }
    expect(mocks.createRemote).not.toHaveBeenCalled()

    mocks.state = {
      ...ownerState(toRuntimeExecutionHostId('hub-a')),
      ...browserCapableRuntime('hub-a'),
      createBrowserTab: createBrowserTabMock()
    }
    mocks.createRemote.mockResolvedValue(false)
    await expect(openWorkspaceBrowserTab(request)).rejects.toThrow('Unable to search with Kagi.')
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })
})

describe('links from a managed server reached over SSH', () => {
  function sshDeployedRuntimeState(
    quirkydDeployment: Record<string, unknown>,
    settings: Record<string, unknown> = {}
  ): Record<string, unknown> {
    return {
      ...ownerState(toRuntimeExecutionHostId('quirkyd-env')),
      runtimeEnvironments: [{ id: 'quirkyd-env', quirkydDeployment }],
      // Headless quirkyd advertises no screencast backend.
      runtimeStatusByEnvironmentId: new Map([
        ['quirkyd-env', { status: { capabilities: [] }, checkedAt: 1 }]
      ]),
      settings,
      createBrowserTab: createBrowserTabMock()
    }
  }
  const sshDeployment = {
    kind: 'ssh',
    sshTargetId: 'ssh-target',
    sshTargetGeneration: 2,
    localPort: 41000,
    remotePort: 41001
  }

  it('opens the link in an SSH-routed desktop tab the runtime workspace still owns', async () => {
    mocks.state = sshDeployedRuntimeState(sshDeployment)

    expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.getState(), WORKSPACE_ID, 'quirkyd-env')).toBe(
      true
    )
    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'http://localhost:3000/',
      intent: { kind: 'url' },
      expectedRuntimeEnvironmentId: 'quirkyd-env'
    })

    expect(mocks.state.createBrowserTab).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'http://localhost:3000/',
      expect.objectContaining({
        browserRuntimeEnvironmentId: null,
        executionHostId: toRuntimeExecutionHostId('quirkyd-env')
      })
    )
    expect(mocks.createRemote).not.toHaveBeenCalled()
  })

  it('keeps a screencast-capable deployment on its runtime browser', async () => {
    mocks.state = {
      ...sshDeployedRuntimeState(sshDeployment),
      ...browserCapableRuntime('quirkyd-env')
    }

    await openWorkspaceBrowserTab({
      workspaceId: WORKSPACE_ID,
      url: 'http://localhost:3000/',
      intent: { kind: 'url' },
      expectedRuntimeEnvironmentId: 'quirkyd-env'
    })

    expect(mocks.createRemote).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'quirkyd-env', waitForRegistration: true })
    )
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
  })

  it.each([
    ['SSH browser routing is off', sshDeployment, { browserSshWorkspaceRoutingEnabled: false }],
    [
      'the user browses this host from this device',
      sshDeployment,
      { browserSshWorkspaceRoutingDisabledTargetIds: ['ssh-target'] }
    ],
    ['the server is a WSL deployment', { kind: 'wsl', distro: 'Ubuntu' }, {}]
  ])('offers only the system browser when %s', async (_label, deployment, settings) => {
    mocks.state = sshDeployedRuntimeState(deployment, settings)

    expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.getState(), WORKSPACE_ID, 'quirkyd-env')).toBe(
      false
    )
    await expect(
      openWorkspaceBrowserTab({
        workspaceId: WORKSPACE_ID,
        url: 'http://localhost:3000/',
        intent: { kind: 'url' },
        expectedRuntimeEnvironmentId: 'quirkyd-env'
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()
    expect(mocks.createRemote).not.toHaveBeenCalled()
  })

  it('opens only non-loopback links from an opted-out managed SSH host on this device', async () => {
    mocks.state = sshDeployedRuntimeState(sshDeployment, {
      openLinksInApp: true,
      browserSshWorkspaceRoutingDisabledTargetIds: ['ssh-target']
    })
    const request = {
      workspaceId: WORKSPACE_ID,
      intent: { kind: 'url' } as const,
      expectedRuntimeEnvironmentId: 'quirkyd-env',
      allowSshDeviceBrowser: true
    }
    await expect(
      openWorkspaceBrowserTab({
        ...request,
        url: 'http://localhost:3000/'
      })
    ).rejects.toThrow('Unable to open URL.')
    expect(mocks.state.createBrowserTab).not.toHaveBeenCalled()

    await openWorkspaceBrowserTab({ ...request, url: 'https://example.com/' })
    expect(mocks.state.createBrowserTab).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'https://example.com/',
      expect.objectContaining({
        browserRuntimeEnvironmentId: null,
        executionHostId: toRuntimeExecutionHostId('quirkyd-env')
      })
    )
    expect(mocks.createRemote).not.toHaveBeenCalled()
  })
  it('does not lend the SSH route to a link asserting another runtime', () => {
    mocks.state = sshDeployedRuntimeState(sshDeployment)

    expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.getState(), WORKSPACE_ID, 'other-env')).toBe(
      false
    )
  })

  it('offers no in-app browser from the paired web client', () => {
    mocks.pairedWeb = true
    mocks.state = sshDeployedRuntimeState(sshDeployment)

    expect(canOpenWorkspaceBrowserTabOnRuntime(mocks.getState(), WORKSPACE_ID, 'quirkyd-env')).toBe(
      false
    )
  })
})
