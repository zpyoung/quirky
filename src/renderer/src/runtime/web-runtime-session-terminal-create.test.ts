import {
  calledMethods,
  queuedReplies,
  repliesByMethod,
  rpcError,
  rpcOk,
  sessionMocks as mocks,
  sessionRequest,
  snapshotReply,
  useTerminalCreateEnvironment,
  type RuntimeCallMock,
  type RuntimeRequest
} from './web-runtime-session-module-mocks-fixture'
import { describe, expect, it, vi } from 'vitest'
import {
  createWebRuntimeAgentSessionTerminal,
  createWebRuntimeAgentSessionTerminalWithLaunchDraft,
  createWebRuntimeSessionTerminal
} from './web-runtime-terminal-creation'
import { readCreatedAgentTerminalIdentity } from './web-runtime-terminal-identity'
import { peekWebSessionFocusIntent } from './web-session-focus-intent'
import {
  ENVIRONMENT_ID,
  FOCUS_LEAF_ID,
  RUNTIME_EXECUTION_HOST_ID,
  WORKTREE_ID,
  makeSnapshot
} from './web-runtime-session-test-harness'
import { stubRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const WORKTREE = `id:${WORKTREE_ID}`
const HOST_AUTHORITY = 'agent-session.host-authority.v1'

function bridge(call: RuntimeCallMock): RuntimeCallMock {
  stubRuntimeEnvironmentBridge({ call })
  return call
}

const hostStatus = (capabilities: string[]) =>
  rpcOk({
    runtimeId: 'runtime-1',
    graphStatus: 'ready',
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2,
    capabilities
  })

/** A host that answers `status.get` with these capabilities, then each listed method. */
function host(
  capabilities: string[],
  handlers: Parameters<typeof repliesByMethod>[0] = {}
): RuntimeCallMock {
  return bridge(repliesByMethod({ 'status.get': () => hostStatus(capabilities), ...handlers }))
}

const agentTerminal = (
  tabId: string,
  handle: string,
  disposition = 'created',
  extra: Record<string, string> = {}
) =>
  rpcOk({
    terminal: {
      handle,
      worktreeId: WORKTREE_ID,
      tabId,
      paneKey: `${tabId}:${FOCUS_LEAF_ID}`,
      ...extra
    },
    disposition
  })

const legacyCreated = (id = 'legacy-tab-1', snapshotVersion = 1) =>
  rpcOk({ tab: { id }, publicationEpoch: 'epoch-1', snapshotVersion })

function create(
  args: Partial<Parameters<typeof createWebRuntimeSessionTerminal>[0]> = {},
  options?: Parameters<typeof createWebRuntimeSessionTerminal>[1]
): ReturnType<typeof createWebRuntimeSessionTerminal> {
  return createWebRuntimeSessionTerminal({ worktreeId: WORKTREE_ID, ...args }, options)
}

const requestsFor = (call: RuntimeCallMock, method: string): RuntimeRequest[] =>
  call.mock.calls.map(([request]) => request).filter((request) => request.method === method)

describe('createWebRuntimeSessionTerminal under host authority', () => {
  useTerminalCreateEnvironment()

  it('keeps same-ID local and runtime worktrees on the selected runtime owner', async () => {
    const selectedHosts: (string | undefined)[] = []
    mocks.setActiveWorktree.mockImplementation((_worktreeId: string, executionHostId?: string) => {
      selectedHosts.push(executionHostId)
    })
    bridge(
      queuedReplies(rpcOk({ tab: { id: 'host-tab-1', leafId: 'host-leaf-1' } }), snapshotReply())
    )

    await expect(create({ environmentId: ENVIRONMENT_ID })).resolves.toEqual({
      status: 'created'
    })

    expect(selectedHosts).toEqual([RUNTIME_EXECUTION_HOST_ID])
  })

  it.each(
    [
      { sessionKind: 'fresh' as const, activate: true },
      { sessionKind: 'fresh' as const, activate: false },
      { sessionKind: 'resume' as const, activate: true },
      { sessionKind: 'resume' as const, activate: false }
    ].flatMap((entry) =>
      [true, false].map((keyboardSupported) => ({ ...entry, keyboardSupported }))
    )
  )(
    'keeps $sessionKind host creation background with activate=$activate and keyboard=$keyboardSupported',
    async ({ sessionKind, activate, keyboardSupported }) => {
      const hostTabId = `host-${sessionKind}-${activate ? 'active' : 'background'}`
      const authority = () => agentTerminal(hostTabId, `term-${sessionKind}`)
      const runtimeCall = host(
        [HOST_AUTHORITY, ...(keyboardSupported ? ['agent-session.keyboard.v1'] : [])],
        { 'terminal.createAgentSession': authority, 'terminal.ensureAgentSession': authority }
      )

      await expect(
        create({
          agentSessionKind: sessionKind,
          launchAgent: 'codex',
          ...(sessionKind === 'resume'
            ? {
                command: "codex resume 'session-1'",
                providerSession: { key: 'session_id' as const, id: 'session-1' }
              }
            : {}),
          activate
        })
      ).resolves.toEqual({ status: 'created' })

      const authorityMethod =
        sessionKind === 'resume' ? 'terminal.ensureAgentSession' : 'terminal.createAgentSession'
      const [authorityRequest] = requestsFor(runtimeCall, authorityMethod)
      expect(authorityRequest).toMatchObject({
        selector: ENVIRONMENT_ID,
        method: authorityMethod,
        params: { presentation: 'background' }
      })
      if (keyboardSupported) {
        expect(authorityRequest).toHaveProperty('params.terminalKittyKeyboardProtocol', true)
      } else {
        expect(authorityRequest).not.toHaveProperty('params.terminalKittyKeyboardProtocol')
      }
      expect(peekWebSessionFocusIntent({ environmentId: ENVIRONMENT_ID }, WORKTREE_ID)).toEqual(
        activate ? { hostTabId, leafId: FOCUS_LEAF_ID } : null
      )
      expect(mocks.acceptReplayedWebSessionTabsSnapshot).toHaveBeenCalledTimes(activate ? 1 : 0)
    }
  )

  // Why: an old host answers the widened ensureAgentSession enum with invalid_argument, which
  // runRemoteAgentSessionLaunch does not retry on — the per-agent probe is the only thing
  // keeping a remote Kimi resume from dying instead of degrading to a legacy launch.
  it.each([
    { gated: false, authority: false },
    { gated: true, authority: true }
  ])(
    'routes a Kimi resume by capability (advertised=$gated) instead of the generic host-authority probe',
    async ({ gated, authority }) => {
      const runtimeCall = host(
        [HOST_AUTHORITY, ...(gated ? ['agent-session.kimi-resume.v1'] : [])],
        {
          'terminal.ensureAgentSession': () => agentTerminal('host-tab-kimi', 'term-kimi'),
          'session.tabs.createTerminal': () =>
            rpcOk({ tab: { id: 'host-tab-kimi', leafId: FOCUS_LEAF_ID } })
        }
      )

      await expect(
        create({
          agentSessionKind: 'resume',
          launchAgent: 'kimi',
          command: "kimi '--session' 'session_431324d7'",
          providerSession: { key: 'session_id', id: 'session_431324d7' }
        })
      ).resolves.toEqual({ status: 'created' })

      const methods = calledMethods(runtimeCall)
      expect(methods.includes('terminal.ensureAgentSession')).toBe(authority)
      expect(methods.includes('session.tabs.createTerminal')).toBe(!authority)
    }
  )

  it('creates paired web agents through host authority so activation is mirrored', async () => {
    const snapshot = {
      ...makeSnapshot(),
      snapshotVersion: 2,
      activeTabId: 'host-tab-2::leaf-1',
      activeTabType: 'terminal' as const,
      tabs: [
        {
          type: 'terminal' as const,
          id: 'host-tab-2::leaf-1',
          parentTabId: 'host-tab-2',
          leafId: 'leaf-1',
          title: 'Terminal 2',
          terminal: 'pty-2',
          status: 'ready' as const,
          isActive: true
        }
      ]
    }
    const runtimeCall = bridge(
      queuedReplies(
        hostStatus([HOST_AUTHORITY]),
        agentTerminal('host-tab-2', 'term_2', 'created', {
          id: 'pty-2',
          title: 'Terminal 2',
          cwd: '/repo/packages/app'
        }),
        rpcOk({ moved: true }),
        rpcOk(snapshot)
      )
    )

    await expect(
      create({
        targetGroupId: 'group-left',
        command: "codex 'linked issue context'",
        cwd: '/repo/packages/app',
        env: { CODEX_PROFILE: 'captured' },
        envToDelete: ['CODEX_HOME', 'QUIRKY_CODEX_HOME'],
        startupCommandDelivery: 'shell-ready',
        launchConfig: {
          agentArgs: '--model gpt-5',
          agentEnv: { CODEX_PROFILE: 'captured' }
        },
        launchAgent: 'codex',
        prompt: 'linked issue context',
        promptDelivery: 'draft',
        agentArgs: '--model gpt-5 --profile captured',
        launchPreferences: { model: 'gpt-5', effort: 'high' },
        viewMode: 'chat',
        activate: true
      })
    ).resolves.toEqual({ status: 'created' })

    expect(runtimeCall).toHaveBeenNthCalledWith(2, {
      ...sessionRequest('terminal.createAgentSession', {
        clientOperationId: expect.stringMatching(/^\d{13}-[0-9a-f]{32}$/),
        worktree: WORKTREE,
        agent: 'codex',
        prompt: 'linked issue context',
        promptDelivery: 'draft',
        agentArgs: '--model gpt-5 --profile captured',
        launchPreferences: { model: 'gpt-5', effort: 'high' },
        startupCwd: '/repo/packages/app',
        viewMode: 'chat',
        presentation: 'background'
      }),
      expectedEnvironmentPairingRevision: undefined
    })
    expect(runtimeCall).toHaveBeenNthCalledWith(
      3,
      sessionRequest('session.tabs.move', {
        worktree: WORKTREE,
        tabId: 'host-tab-2',
        targetGroupId: 'group-left',
        kind: 'move-to-group'
      })
    )
    expect(runtimeCall).toHaveBeenNthCalledWith(
      4,
      sessionRequest('session.tabs.list', { worktree: WORKTREE })
    )
    expect(mocks.applyWebSessionTabsSnapshot).toHaveBeenCalledWith(
      { state: 'before', activeWorktreeId: WORKTREE_ID },
      snapshot,
      ENVIRONMENT_ID
    )
  })

  it.each(['session.tabs.move', 'session.tabs.list'] as const)(
    'treats %s failure after host creation as accepted so callers do not duplicate the agent',
    async (failedMethod) => {
      const runtimeCall = host([HOST_AUTHORITY], {
        'terminal.createAgentSession': () => agentTerminal('host-tab-created', 'term_created'),
        [failedMethod]: () => {
          throw new Error(`${failedMethod} unavailable`)
        }
      })

      await expect(
        create({
          targetGroupId: failedMethod === 'session.tabs.move' ? 'group-left' : undefined,
          launchAgent: 'codex',
          activate: true
        })
      ).resolves.toEqual({ status: 'created' })

      expect(requestsFor(runtimeCall, 'terminal.createAgentSession')).toHaveLength(1)
    }
  )

  it('replays an ambiguous fresh-create failure with the same operation ID', async () => {
    let createAttempts = 0
    const runtimeCall = host([HOST_AUTHORITY], {
      'terminal.createAgentSession': () => {
        createAttempts += 1
        if (createAttempts === 1) {
          throw new Error('connection closed before response')
        }
        return agentTerminal('host-tab-replayed', 'term_replayed', 'replayed')
      }
    })

    await expect(create({ launchAgent: 'codex', targetGroupId: 'group-left' })).resolves.toEqual({
      status: 'created'
    })

    const operationIds = requestsFor(runtimeCall, 'terminal.createAgentSession').map(
      (request) => request.params.clientOperationId
    )
    expect(operationIds).toHaveLength(2)
    expect(operationIds[0]).toBe(operationIds[1])
  })

  it('delivers generated continuation context after host-authoritative creation', async () => {
    const runtimeCall = host([HOST_AUTHORITY], {
      'terminal.createAgentSession': () => agentTerminal('host-tab-2', 'term_created')
    })

    await expect(
      createWebRuntimeAgentSessionTerminal({
        worktreeId: WORKTREE_ID,
        agentSessionKind: 'fresh',
        agent: 'claude',
        command: 'claude',
        promptAfterReady: 'continue the unfinished task',
        submitPrompt: true,
        forcePromptPaste: true
      })
    ).resolves.toEqual({ outcome: { status: 'created' }, promptDelivered: true })

    const [createRequest] = requestsFor(runtimeCall, 'terminal.createAgentSession')
    expect(createRequest).toMatchObject({ params: { agent: 'claude' } })
    expect(createRequest?.params).not.toHaveProperty('prompt')
    expect(mocks.deliverLaunchPromptToAgentTab).toHaveBeenCalledWith({
      tabId: 'web-terminal-host-tab-2',
      content: 'continue the unfinished task',
      agent: 'claude',
      submit: true,
      forcePaste: true
    })
  })

  it('seeds the chat composer for a draft that rode in on the launch command', async () => {
    host([HOST_AUTHORITY], {
      'terminal.createAgentSession': () => agentTerminal('host-tab-2', 'term_created')
    })

    await expect(
      createWebRuntimeAgentSessionTerminalWithLaunchDraft({
        worktreeId: WORKTREE_ID,
        agentSessionKind: 'fresh',
        agent: 'claude',
        command: "claude --prefill 'https://github.com/o/r/issues/12'",
        launchDraft: 'https://github.com/o/r/issues/12'
      })
    ).resolves.toEqual({ status: 'created' })

    // No paste runs for an argv-prefill draft, so this is the only thing that
    // fills the mirrored tab's composer on this host class.
    expect(mocks.deliverLaunchPromptToAgentTab).not.toHaveBeenCalled()
    expect(mocks.seedNativeChatLaunchDraftForAgentTab).toHaveBeenCalledWith({
      tabId: 'web-terminal-host-tab-2',
      agent: 'claude',
      text: 'https://github.com/o/r/issues/12'
    })
  })
})

describe('createWebRuntimeSessionTerminal legacy create', () => {
  useTerminalCreateEnvironment()

  const legacyParams = (overrides: Record<string, unknown>) => ({
    worktree: WORKTREE,
    afterTabId: undefined,
    targetGroupId: undefined,
    command: undefined,
    cwd: undefined,
    startupCommandDelivery: undefined,
    activate: false,
    select: true,
    navigation: 'caller',
    ...overrides
  })

  it('keeps exact legacy ordering when structured creation cannot express afterTabId', async () => {
    const runtimeCall = bridge(queuedReplies(legacyCreated('host-tab-2', 2), snapshotReply()))

    await expect(
      create({
        afterTabId: 'web-terminal-host-tab-1%3A%3Aleaf-1',
        targetGroupId: 'group-left',
        agentSessionKind: 'fresh',
        agent: 'codex',
        activate: true
      })
    ).resolves.toEqual({ status: 'created' })

    expect(runtimeCall).toHaveBeenNthCalledWith(
      1,
      sessionRequest(
        'session.tabs.createTerminal',
        legacyParams({
          afterTabId: 'host-tab-1::leaf-1',
          targetGroupId: 'group-left',
          agent: 'codex'
        })
      )
    )
    expect(calledMethods(runtimeCall)).toEqual(['session.tabs.createTerminal', 'session.tabs.list'])
  })

  it.each([
    {
      agent: 'codex' as const,
      predecessor: 'web-terminal-host-tab-1',
      afterTabId: 'web-terminal-host-tab-1%3A%3Aleaf-1'
    },
    {
      agent: undefined,
      predecessor: 'web-terminal-host-tab-1',
      afterTabId: 'web-terminal-host-tab-1%3A%3Aleaf-1'
    },
    { agent: undefined, predecessor: 'local-browser-tab', afterTabId: 'local-browser-tab' },
    {
      agent: undefined,
      predecessor: 'web-terminal-host-tab-1%3A%3Aleaf-1',
      afterTabId: 'web-terminal-host-tab-1%3A%3Aleaf-1'
    }
  ])(
    'settles after $afterTabId for $agent creation without activating it',
    async ({ agent, predecessor, afterTabId }) => {
      const successor = 'web-terminal-host-tab-3'
      const created = 'web-terminal-host-tab-2'
      const tabOrder = [predecessor, successor, created]
      const reorderUnifiedTabs = vi.fn()
      mocks.getState.mockReturnValue({
        ...mocks.getState(),
        unifiedTabsByWorktree: {
          [WORKTREE_ID]: tabOrder.map((id) => ({ id, groupId: 'client-group' }))
        },
        groupsByWorktree: { [WORKTREE_ID]: [{ id: 'client-group', tabOrder }] },
        reorderUnifiedTabs,
        moveUnifiedTabToGroup: mocks.moveUnifiedTabToGroup
      })
      bridge(
        repliesByMethod({
          'session.tabs.createTerminal': () => legacyCreated('host-tab-2::leaf-2', 2)
        })
      )

      await expect(create({ afterTabId, agent, activate: false })).resolves.toEqual({
        status: 'created'
      })

      expect(reorderUnifiedTabs).toHaveBeenCalledExactlyOnceWith(
        'client-group',
        [predecessor, created, successor],
        { recordInteraction: false }
      )
      expect(mocks.moveUnifiedTabToGroup).not.toHaveBeenCalled()
    }
  )

  it('can create a terminal without selecting the target worktree', async () => {
    const setStateResults: unknown[] = []
    mocks.setState.mockImplementation((updater: (state: unknown) => unknown) => {
      setStateResults.push(updater({ state: 'before', activeWorktreeId: 'main-worktree' }))
    })
    bridge(queuedReplies(legacyCreated('host-tab-2::leaf-1', 2), snapshotReply()))

    await expect(create({ activate: true, selectWorktree: false })).resolves.toEqual({
      status: 'created'
    })

    expect(setStateResults).not.toContainEqual({ activeWorktreeId: WORKTREE_ID })
  })

  it('preserves the legacy fresh-agent path when host authority is unavailable', async () => {
    const runtimeCall = host([], { 'session.tabs.createTerminal': () => legacyCreated() })

    await expect(create({ launchAgent: 'codex', targetGroupId: 'group-left' })).resolves.toEqual({
      status: 'created'
    })

    expect(runtimeCall).toHaveBeenNthCalledWith(
      2,
      sessionRequest(
        'session.tabs.createTerminal',
        legacyParams({ targetGroupId: 'group-left', launchAgent: 'codex' })
      )
    )
    expect(calledMethods(runtimeCall)).toEqual([
      'status.get',
      'session.tabs.createTerminal',
      'session.tabs.list'
    ])
  })

  it('preserves the opaque legacy resume payload on an old host', async () => {
    const runtimeCall = host([], { 'session.tabs.createTerminal': () => legacyCreated() })
    const launch = () => ({
      command: "codex resume 'session-1'",
      env: { CODEX_PROFILE: 'captured' },
      launchConfig: {
        agentCommand: 'codex',
        agentArgs: '',
        agentEnv: { CODEX_PROFILE: 'captured' }
      },
      launchAgent: 'codex' as const
    })

    await expect(
      create({
        ...launch(),
        agentSessionKind: 'resume',
        providerSession: { key: 'session_id', id: 'session-1' }
      })
    ).resolves.toEqual({ status: 'created' })

    expect(runtimeCall).toHaveBeenNthCalledWith(
      2,
      sessionRequest('session.tabs.createTerminal', legacyParams(launch()))
    )
  })

  it('uses the exact legacy OMP resume when an older host only advertises base authority', async () => {
    const runtimeCall = host([HOST_AUTHORITY], {
      'terminal.ensureAgentSession': () => rpcError('invalid_argument', 'old host rejected OMP'),
      'session.tabs.createTerminal': () => legacyCreated()
    })

    await expect(
      create({
        agentSessionKind: 'resume',
        launchAgent: 'omp',
        command: "omp --resume '/custom/omp/project/session.jsonl'",
        env: { PI_CODING_AGENT_DIR: '/custom/omp' },
        launchConfig: {
          agentCommand: 'omp',
          agentArgs: '',
          agentEnv: { PI_CODING_AGENT_DIR: '/custom/omp' },
          ompResumeFilePath: '/custom/omp/project/session.jsonl'
        },
        providerSession: { key: 'session_id', id: 'session-1' }
      })
    ).resolves.toEqual({ status: 'created' })

    expect(calledMethods(runtimeCall)).toEqual([
      'status.get',
      'session.tabs.createTerminal',
      'session.tabs.list'
    ])
    expect(runtimeCall.mock.calls[1]?.[0]).toMatchObject({
      params: {
        command: "omp --resume '/custom/omp/project/session.jsonl'",
        env: { PI_CODING_AGENT_DIR: '/custom/omp' },
        launchAgent: 'omp'
      }
    })
  })
})

describe('a terminal the host fails to create', () => {
  useTerminalCreateEnvironment()

  const HOST_REFUSAL = 'Profile state write failed without a confirmed rollback'
  const refusal = () => vi.fn().mockResolvedValue(rpcError('runtime_error', HOST_REFUSAL))

  function failingHost(call: RuntimeCallMock): void {
    bridge(call)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  }

  it.each([
    {
      name: 'passes on the host’s reason, since no tab or pane will ever show it',
      call: refusal,
      reason: HOST_REFUSAL
    },
    {
      name: 'says unconfirmed, never failed, when the reply was lost',
      call: () =>
        vi
          .fn()
          .mockResolvedValue(
            rpcError('runtime_timeout', 'Timed out waiting for the remote Quirky runtime')
          ),
      reason: 'Timed out'
    },
    {
      name: 'says the same for a browser client request timeout',
      call: () =>
        vi.fn().mockRejectedValue(new Error('Request timed out: session.tabs.createTerminal')),
      reason: 'Request timed out'
    }
  ])('$name', async ({ call, reason }) => {
    failingHost(call())

    await expect(create({ activate: true })).resolves.toMatchObject({ status: 'failed' })

    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      'Quirky couldn’t confirm that the new terminal opened on the host.',
      expect.objectContaining({ description: expect.stringContaining(reason) })
    )
    // One toast per workspace however often automatic seeding retries.
    expect(toastError.mock.calls[0][1]).toMatchObject({
      id: `web-runtime-terminal-create:active:${WORKTREE_ID}`
    })
  })

  it('stays quiet for a caller that reports the failure itself', async () => {
    failingHost(refusal())

    await create({ activate: true }, { notifyFailure: false })

    expect(toastError).not.toHaveBeenCalled()
  })

  it('stays quiet when no host session exists, so callers can fall back to a local tab', async () => {
    vi.stubGlobal('__QUIRKY_WEB_CLIENT__', false)
    mocks.getState.mockReturnValue({ ...mocks.getState(), settings: {} })

    await expect(create({ activate: true })).resolves.toMatchObject({ status: 'failed' })

    expect(toastError).not.toHaveBeenCalled()
  })
})

describe('readCreatedAgentTerminalIdentity', () => {
  it('reads host coordinates while accepting additive and legacy fields', () => {
    expect(
      readCreatedAgentTerminalIdentity({
        terminal: { tabId: 'tab', paneKey: 'tab:leaf', future: true },
        disposition: 'created'
      })
    ).toEqual({ terminal: { tabId: 'tab', paneKey: 'tab:leaf' } })
    expect(readCreatedAgentTerminalIdentity({ terminal: { paneKey: null } })).toEqual({
      terminal: { tabId: undefined, paneKey: null }
    })
  })

  it.each([
    null,
    {},
    { terminal: null },
    { terminal: 'pty' },
    { terminal: { tabId: 12 } },
    { terminal: { paneKey: false } }
  ])('rejects malformed host coordinates: %j', (value) => {
    expect(() => readCreatedAgentTerminalIdentity(value)).toThrow('Host returned')
  })
})
