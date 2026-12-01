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

import { main } from './index'
import { RuntimeClientError, RuntimeRpcFailureError } from './runtime-client'
import { buildWorktree, okFixture, queueFixtures, worktreeListFixture } from './test-fixtures'
import { pairRuntimeEnvironment, useWorktreeAwarenessEnvironment } from './index-test-harness'
import {
  agentLaunchChatFixture,
  agentLaunchChatHostFixture,
  agentLaunchFixture,
  agentLaunchHostFixture
} from './agent-launch-test-fixtures'

const WORKTREE_ID = 'repo-1::/tmp/repo'

async function runRefused(argv: string[], exitCode = 1): Promise<string> {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const priorExitCode = process.exitCode
  await main(argv, '/tmp/repo')
  expect(process.exitCode).toBe(exitCode)
  process.exitCode = priorExitCode
  return [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join('\n')
}

function launchCalls(): unknown[][] {
  return callMock.mock.calls.filter(
    ([method]) =>
      method === 'agent.launchReplay' || method === 'agent.launch' || method === 'worktree.create'
  )
}

describe('quirky cli agent launch', () => {
  useWorktreeAwarenessEnvironment({
    callMock,
    serveQuirkyAppMock,
    getDefaultUserDataPathMock,
    addEnvironmentFromPairingCodeMock,
    listEnvironmentsMock,
    spawnMock
  })

  it('starts an agent in the current worktree through agent.launch', async () => {
    queueFixtures(
      callMock,
      okFixture('req_folders', { folderWorkspaces: [] }),
      worktreeListFixture([buildWorktree('/tmp/repo', 'main', 'abc', 'repo-1')]),
      agentLaunchHostFixture(),
      agentLaunchFixture(WORKTREE_ID)
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      [
        'agent',
        'launch',
        '--agent',
        'codex',
        '--model',
        'gpt-5.5',
        '--effort',
        'high',
        '--prompt',
        'Write the design doc',
        '--json'
      ],
      '/tmp/repo/src'
    )

    expect(callMock).toHaveBeenNthCalledWith(4, 'agent.launchReplay', {
      target: { kind: 'existing', worktree: `id:${WORKTREE_ID}` },
      presentation: 'background',
      agent: 'codex',
      prompt: { text: 'Write the design doc', delivery: 'submit' },
      sessionOptions: { model: 'gpt-5.5', effort: 'high' },
      launchSource: 'cli',
      operationId: expect.any(String)
    })
    expect(JSON.parse(String(logSpy.mock.calls[0]?.[0])).result.receipt.reason).toBe('user_default')
  })

  it('starts a chat on the named engine as a chat provider launch', async () => {
    queueFixtures(callMock, agentLaunchChatHostFixture(), agentLaunchChatFixture(WORKTREE_ID))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      [
        'agent',
        'launch',
        '--agent',
        'chat',
        '--engine',
        'codex',
        '--worktree',
        `id:${WORKTREE_ID}`
      ],
      '/tmp/repo'
    )

    expect(callMock).toHaveBeenCalledWith('agent.launchReplay', {
      target: { kind: 'existing', worktree: `id:${WORKTREE_ID}` },
      presentation: 'background',
      agent: 'chat',
      engine: 'codex',
      launchSource: 'cli',
      operationId: expect.any(String)
    })
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('agent: chat (codex)')
  })

  it('leaves the engine to the host for a chat with no --engine', async () => {
    queueFixtures(callMock, agentLaunchChatHostFixture(), agentLaunchChatFixture(WORKTREE_ID))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['agent', 'launch', '--agent', 'chat', '--worktree', `id:${WORKTREE_ID}`, '--json'],
      '/tmp/repo'
    )

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.not.objectContaining({ engine: expect.anything() })
    )
    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({ agent: 'chat' })
    )
  })

  it('sends a chat as engine plus surface to a host that predates the chat provider', async () => {
    queueFixtures(callMock, agentLaunchHostFixture(), agentLaunchChatFixture(WORKTREE_ID))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      [
        'agent',
        'launch',
        '--agent',
        'chat',
        '--engine',
        'claude',
        '--worktree',
        `id:${WORKTREE_ID}`,
        '--json'
      ],
      '/tmp/repo'
    )

    expect(callMock).toHaveBeenCalledWith('agent.launchReplay', {
      target: { kind: 'existing', worktree: `id:${WORKTREE_ID}` },
      presentation: 'background',
      agent: 'claude',
      surface: 'chat',
      launchSource: 'cli',
      operationId: expect.any(String)
    })
  })

  it('asks for --engine when a host that predates the chat provider would have to choose', async () => {
    queueFixtures(callMock, agentLaunchHostFixture())

    const output = await runRefused([
      'agent',
      'launch',
      '--agent',
      'chat',
      '--worktree',
      `id:${WORKTREE_ID}`,
      '--json'
    ])

    expect(JSON.parse(output).error.message).toBe('This host needs --engine to start a chat.')
    expect(launchCalls()).toEqual([])
  })

  it.each([
    [['--agent', 'chat', '--surface', 'terminal'], '--surface terminal cannot start a chat'],
    [['--agent', 'codex', '--engine', 'claude'], '--engine requires --agent chat'],
    [['--agent', 'chat', '--engine', 'not-an-agent'], 'Unknown TUI agent'],
    [['--agent', 'chat', '--engine', 'claude', '--effort', 'high'], '--effort requires --model'],
    [
      ['--agent', 'chat', '--engine', 'codex', '--model', 'gpt-5.5', '--effort', 'turbo'],
      'does not support effort'
    ]
  ])('refuses %j before launching', async (flags, message) => {
    const output = await runRefused(
      ['agent', 'launch', ...flags, '--worktree', `id:${WORKTREE_ID}`, '--json'],
      2
    )

    expect(output).toContain(message)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('switches to the new tab only with --focus', async () => {
    queueFixtures(callMock, agentLaunchHostFixture(), agentLaunchFixture(WORKTREE_ID))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(
      ['agent', 'launch', '--agent', 'claude', '--worktree', `id:${WORKTREE_ID}`, '--focus'],
      '/tmp/repo'
    )

    expect(callMock).toHaveBeenCalledWith('agent.launchReplay', {
      target: { kind: 'existing', worktree: `id:${WORKTREE_ID}` },
      presentation: 'focused',
      agent: 'claude',
      launchSource: 'cli',
      operationId: expect.any(String)
    })
  })

  it('honors the paired execution host for agent launch', async () => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'server-1')
    queueFixtures(callMock, agentLaunchHostFixture(), agentLaunchFixture('folder:server-folder'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await main(
      [
        'agent',
        'launch',
        '--agent',
        'codex',
        '--environment',
        'server-1',
        '--worktree',
        'id:folder:server-folder',
        '--json'
      ],
      '/tmp/repo'
    )
    expect(runtimeClientConstructorMock).toHaveBeenCalledWith(undefined, 'server-1')
    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({ target: { kind: 'existing', worktree: 'id:folder:server-folder' } })
    )
    expect(callMock).not.toHaveBeenCalledWith('folderWorkspace.list')
  })

  it('returns an exact recovery command and removes blind retry advice after a lost reply', async () => {
    queueFixtures(callMock, agentLaunchHostFixture())
    callMock.mockRejectedValueOnce(
      new RuntimeClientError(
        'runtime_unavailable',
        'The Quirky runtime closed the connection before responding. Restart Quirky and try again.'
      )
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const previousExitCode = process.exitCode
    const args = [
      'agent',
      'launch',
      '--agent',
      'codex',
      '--worktree',
      `id:${WORKTREE_ID}`,
      '--prompt',
      'Fix it',
      '--json'
    ]
    await main(args, '/tmp/repo')
    process.exitCode = previousExitCode
    const error = JSON.parse(String(logSpy.mock.calls[0]?.[0])).error
    expect(error.code).toBe('agent_session_operation_unknown')
    expect(error.data.retrySafe).toBe(true)
    expect(error.data.recoveryCommand).toEqual([
      expect.any(String),
      ...args,
      '--retry-launch',
      error.data.operationId
    ])
    expect(JSON.stringify(error)).not.toContain('Restart Quirky and try again')
    expect(launchCalls()).toHaveLength(1)
  })

  it.each([['--retry-launch'], ['--retry-launch', ' ']])(
    'rejects an invalid retry identity before launching: %j',
    async (...retryArgs) => {
      const output = await runRefused(
        [
          'agent',
          'launch',
          '--agent',
          'codex',
          '--worktree',
          `id:${WORKTREE_ID}`,
          ...retryArgs,
          '--json'
        ],
        2
      )
      expect(JSON.parse(output).error).toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('--retry-launch')
      })
      expect(callMock).not.toHaveBeenCalled()
    }
  )

  it('keeps recovery identity when an older replacement host refuses a replay method', async () => {
    const operationId = `${Date.now()}-${'c'.repeat(32)}`
    queueFixtures(callMock, agentLaunchHostFixture())
    callMock.mockRejectedValueOnce(
      new RuntimeRpcFailureError({
        id: 'refused',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method' },
        _meta: { runtimeId: 'replacement' }
      })
    )
    const output = await runRefused([
      'agent',
      'launch',
      '--agent',
      'codex',
      '--worktree',
      `id:${WORKTREE_ID}`,
      '--retry-launch',
      operationId,
      '--json'
    ])
    const error = JSON.parse(output).error
    expect(error.code).toBe('agent_session_operation_unknown')
    expect(error.data.operationId).toBe(operationId)
    expect(error.data.nextSteps.join(' ')).toContain('never retry as a fresh launch')
    expect(launchCalls()).toHaveLength(1)
  })

  it('uses the caller folder identity after validating its native host and enclosing path', async () => {
    process.env.QUIRKY_WORKSPACE_ID = 'folder:caller'
    queueFixtures(
      callMock,
      okFixture('folders', {
        folderWorkspaces: [
          { id: 'caller', folderPath: '/tmp/folder', projectGroupId: 'local' },
          { id: 'nested', folderPath: '/tmp/folder/src', projectGroupId: 'local' },
          { id: 'remote', folderPath: '/tmp/folder', projectGroupId: 'ssh' }
        ]
      }),
      okFixture('groups', { groups: [{ id: 'local' }, { id: 'ssh', connectionId: 'ssh-1' }] }),
      okFixture('repos', { repos: [] }),
      agentLaunchHostFixture(),
      agentLaunchFixture('folder:caller')
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await main(['agent', 'launch', '--agent', 'codex', '--json'], '/tmp/folder/src/nested')
    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({ target: { kind: 'existing', worktree: 'id:folder:caller' } })
    )
    expect(callMock).not.toHaveBeenCalledWith('worktree.list', expect.anything())
  })

  it('ignores an inherited remote folder identity and uses the local Git fallback', async () => {
    process.env.QUIRKY_WORKSPACE_ID = 'folder:remote'
    queueFixtures(
      callMock,
      okFixture('folders', {
        folderWorkspaces: [{ id: 'remote', folderPath: '/tmp/repo', projectGroupId: 'ssh' }]
      }),
      okFixture('groups', { groups: [{ id: 'ssh', connectionId: 'ssh-1' }] }),
      okFixture('repos', { repos: [] }),
      worktreeListFixture([buildWorktree('/tmp/repo', 'main', 'abc', 'repo-1')]),
      agentLaunchHostFixture(),
      agentLaunchFixture(WORKTREE_ID)
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await main(['agent', 'launch', '--agent', 'codex', '--json'], '/tmp/repo/src')
    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({ target: { kind: 'existing', worktree: `id:${WORKTREE_ID}` } })
    )
  })

  it('refuses on a host older than agent.launch instead of opening a terminal', async () => {
    queueFixtures(callMock, okFixture('req_status', { capabilities: [] }))

    const output = await runRefused([
      'agent',
      'launch',
      '--agent',
      'codex',
      '--worktree',
      `id:${WORKTREE_ID}`,
      '--json'
    ])

    expect(output).toContain('cannot start agents from the CLI')
    expect(launchCalls()).toEqual([])
  })

  it('refuses a model on a host older than agent.launch rather than dropping it', async () => {
    queueFixtures(callMock, okFixture('req_status', { capabilities: [] }))

    const output = await runRefused([
      'worktree',
      'create',
      '--repo',
      'id:repo-1',
      '--name',
      'design',
      '--no-parent',
      '--agent',
      'codex',
      '--model',
      'gpt-5.5',
      '--json'
    ])

    expect(output).toContain('cannot start an agent on a chosen model or effort')
    expect(launchCalls()).toEqual([])
  })

  it.each([
    [['--agent', 'codex', '--effort', 'high'], '--effort requires --model'],
    [['--model', 'gpt-5.5'], '--model requires --agent'],
    [['--agent', 'codex', '--model', 'gpt-5.5', '--effort', 'turbo'], 'does not support effort'],
    [['--surface', 'terminal'], '--surface requires --agent']
  ])('refuses %j before creating anything', async (flags, message) => {
    const output = await runRefused(
      [
        'worktree',
        'create',
        '--repo',
        'id:repo-1',
        '--name',
        'design',
        '--no-parent',
        ...flags,
        '--json'
      ],
      2
    )

    expect(output).toContain(message)
    expect(callMock).not.toHaveBeenCalled()
  })
})
