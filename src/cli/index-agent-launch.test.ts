import { describe, expect, it } from 'vitest'
import {
  callMock,
  calledMethods,
  createParams,
  expectUsageError,
  listEnvironmentsMock,
  listing,
  lastJson,
  logged,
  loggedJson,
  stderr,
  stdout,
  rejectNext,
  rpcFailure,
  run,
  runtimeClientConstructorMock,
  useCli,
  worktree
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'
import { okFixture, queueFixtures } from './test-fixtures'
import {
  agentLaunchChatFixture,
  agentLaunchChatHostFixture,
  agentLaunchFixture,
  agentLaunchHostFixture
} from './agent-launch-test-fixtures'

const WORKTREE_ID = 'repo-1::/tmp/repo'
const HERE = ['--worktree', `id:${WORKTREE_ID}`]
const CREATE = 'worktree create --repo id:repo-1 --name design'

const launch = (flags: string) => ['agent', 'launch', ...flags.split(' '), ...HERE]
const ok = (result: unknown) => okFixture('req', result)
const queue = (...fixtures: Parameters<typeof queueFixtures>[1][]) =>
  queueFixtures(callMock, ...fixtures)
const launchCalls = () =>
  calledMethods().filter(
    (method) =>
      method === 'agent.launchReplay' || method === 'agent.launch' || method === 'worktree.create'
  )
const launchParams = (params: Record<string, unknown>) => ({
  target: { kind: 'existing', worktree: `id:${WORKTREE_ID}` },
  presentation: 'background',
  launchSource: 'cli',
  operationId: expect.any(String),
  ...params
})
const targeting = (selector: string) =>
  expect.objectContaining({ target: { kind: 'existing', worktree: selector } })
const shownWorktree = (name: string) => ok({ worktree: worktree(`/tmp/repo/${name}`, name) })

async function runRefused(argv: string[], exitCode = 1): Promise<string> {
  await run(argv)
  expect(process.exitCode).toBe(exitCode)
  return stdout()
}

describe('quirky cli agent launch', () => {
  useCli()

  it('starts an agent in the current worktree through agent.launch', async () => {
    queue(
      ok({ folderWorkspaces: [] }),
      ok(listing(worktree())),
      agentLaunchHostFixture(),
      agentLaunchFixture(WORKTREE_ID)
    )

    await run(
      [
        ...'agent launch --agent codex --model gpt-5.5 --effort high --json --prompt'.split(' '),
        'Write the design doc'
      ],
      '/tmp/repo/src'
    )

    expect(callMock).toHaveBeenNthCalledWith(
      4,
      'agent.launchReplay',
      launchParams({
        agent: 'codex',
        prompt: { text: 'Write the design doc', delivery: 'submit' },
        sessionOptions: { model: 'gpt-5.5', effort: 'high' }
      })
    )
    expect(loggedJson().result.receipt.reason).toBe('user_default')
  })

  it('starts a chat on the named engine as a chat provider launch', async () => {
    queue(agentLaunchChatHostFixture(), agentLaunchChatFixture(WORKTREE_ID))

    await run(launch('--agent chat --engine codex'))

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      launchParams({ agent: 'chat', engine: 'codex' })
    )
    expect(logged()).toContain('agent: chat (codex)')
  })

  it('leaves the engine to the host for a chat with no --engine', async () => {
    queue(agentLaunchChatHostFixture(), agentLaunchChatFixture(WORKTREE_ID))

    await run(launch('--agent chat --json'))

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
    queue(agentLaunchHostFixture(), agentLaunchChatFixture(WORKTREE_ID))

    await run(launch('--agent chat --engine claude --json'))

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      launchParams({ agent: 'claude', surface: 'chat' })
    )
  })

  it('asks for --engine when a host that predates the chat provider would have to choose', async () => {
    queue(agentLaunchHostFixture())

    const output = await runRefused(launch('--agent chat --json'))

    expect(JSON.parse(output).error.message).toBe('This host needs --engine to start a chat.')
    expect(launchCalls()).toEqual([])
  })

  it.each([
    ['--agent chat --surface terminal', '--surface terminal cannot start a chat'],
    ['--agent codex --engine claude', '--engine requires --agent chat'],
    ['--agent chat --engine not-an-agent', 'Unknown TUI agent'],
    ['--agent chat --engine claude --effort high', '--effort requires --model'],
    ['--agent chat --engine codex --model gpt-5.5 --effort turbo', 'does not support effort']
  ])('refuses %s before launching', async (flags, message) => {
    await expectUsageError(launch(`${flags} --json`), message)
  })

  it('switches to the new tab only with --focus', async () => {
    queue(agentLaunchHostFixture(), agentLaunchFixture(WORKTREE_ID))

    await run(launch('--agent claude --focus'))

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      launchParams({ presentation: 'focused', agent: 'claude' })
    )
  })

  it('honors the paired execution host for agent launch', async () => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'server-1')
    queue(agentLaunchHostFixture(), agentLaunchFixture('folder:server-folder'))

    await run(
      'agent launch --agent codex --environment server-1 --worktree id:folder:server-folder --json'
    )

    expect(runtimeClientConstructorMock).toHaveBeenCalledWith(undefined, 'server-1')
    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      targeting('id:folder:server-folder')
    )
    expect(callMock).not.toHaveBeenCalledWith('folderWorkspace.list')
  })

  it('returns an exact recovery command and removes blind retry advice after a lost reply', async () => {
    queue(agentLaunchHostFixture())
    rejectNext(
      'runtime_unavailable',
      'The Quirky runtime closed the connection before responding. Restart Quirky and try again.'
    )
    const args = [...launch('--agent codex'), '--prompt', 'Fix it', '--json']
    await run(args)

    const { error } = loggedJson()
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

  it('repeats why a loop refused the launch, and never says that the agent may run', async () => {
    const refusal = {
      code: 'loop_start_refused',
      message: 'The loop that this work belongs to is paused, so no other agent starts for it.'
    }
    queue(agentLaunchHostFixture())
    callMock.mockRejectedValueOnce(rpcFailure(refusal))

    const output = await runRefused(launch('--agent codex --json'), 6)

    const { error } = JSON.parse(output)
    expect(error).toMatchObject({ ...refusal, data: { stableCode: 'unauthorized' } })
    expect(output).not.toContain('--retry-launch')
  })

  it.each([['--retry-launch'], ['--retry-launch', ' ']])(
    'rejects an invalid retry identity before launching: %j',
    async (...retryArgs) => {
      await run([...launch('--agent codex'), ...retryArgs, '--json'])

      expect(process.exitCode).toBe(2)
      expect(lastJson().error).toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('--retry-launch')
      })
      expect(callMock).not.toHaveBeenCalled()
    }
  )

  it('keeps recovery identity when an older replacement host refuses a replay method', async () => {
    const operationId = `${Date.now()}-${'c'.repeat(32)}`
    queue(agentLaunchHostFixture())
    callMock.mockRejectedValueOnce(
      rpcFailure({ code: 'method_not_found', message: 'Unknown method' })
    )

    const output = await runRefused(launch(`--agent codex --retry-launch ${operationId} --json`))

    const { error } = JSON.parse(output)
    expect(error.code).toBe('agent_session_operation_unknown')
    expect(error.data.operationId).toBe(operationId)
    expect(error.data.nextSteps.join(' ')).toContain('never retry as a fresh launch')
    expect(launchCalls()).toHaveLength(1)
  })

  it('uses the caller folder identity after validating its native host and enclosing path', async () => {
    process.env.QUIRKY_WORKSPACE_ID = 'folder:caller'
    queue(
      ok({
        folderWorkspaces: [
          { id: 'caller', folderPath: '/tmp/folder', projectGroupId: 'local' },
          { id: 'nested', folderPath: '/tmp/folder/src', projectGroupId: 'local' },
          { id: 'remote', folderPath: '/tmp/folder', projectGroupId: 'ssh' }
        ]
      }),
      ok({ groups: [{ id: 'local' }, { id: 'ssh', connectionId: 'ssh-1' }] }),
      ok({ repos: [] }),
      agentLaunchHostFixture(),
      agentLaunchFixture('folder:caller')
    )

    await run('agent launch --agent codex --json', '/tmp/folder/src/nested')

    expect(callMock).toHaveBeenCalledWith('agent.launchReplay', targeting('id:folder:caller'))
    expect(callMock).not.toHaveBeenCalledWith('worktree.list', expect.anything())
  })

  it('ignores an inherited remote folder identity and uses the local Git fallback', async () => {
    process.env.QUIRKY_WORKSPACE_ID = 'folder:remote'
    queue(
      ok({ folderWorkspaces: [{ id: 'remote', folderPath: '/tmp/repo', projectGroupId: 'ssh' }] }),
      ok({ groups: [{ id: 'ssh', connectionId: 'ssh-1' }] }),
      ok({ repos: [] }),
      ok(listing(worktree())),
      agentLaunchHostFixture(),
      agentLaunchFixture(WORKTREE_ID)
    )

    await run('agent launch --agent codex --json', '/tmp/repo/src')

    expect(callMock).toHaveBeenCalledWith('agent.launchReplay', targeting(`id:${WORKTREE_ID}`))
  })

  it.each([
    [
      'refuses on a host older than agent.launch instead of opening a terminal',
      launch('--agent codex --json'),
      'cannot start agents from the CLI'
    ],
    [
      'refuses a model on a host older than agent.launch rather than dropping it',
      `${CREATE} --no-parent --agent codex --model gpt-5.5 --json`.split(' '),
      'cannot start an agent on a chosen model or effort'
    ]
  ])('%s', async (_name, argv, message) => {
    queue(ok({ capabilities: [] }))

    const output = await runRefused(argv)

    expect(output).toContain(message)
    expect(launchCalls()).toEqual([])
  })

  it.each([
    ['--agent codex --effort high', '--effort requires --model'],
    ['--model gpt-5.5', '--model requires --agent'],
    ['--agent codex --model gpt-5.5 --effort turbo', 'does not support effort'],
    ['--surface terminal', '--surface requires --agent']
  ])('refuses %s before creating anything', async (flags, message) => {
    await expectUsageError(`${CREATE} --no-parent ${flags} --json`, message)
  })
})

describe('quirky cli agent worktree create', () => {
  useCli()

  const AGENT_TASK = 'repo-1::/tmp/repo/agent-task'

  it('starts an agent worktree through agent.launch, in the background unless activation is explicit', async () => {
    queue(
      ok(listing(worktree())),
      agentLaunchHostFixture(),
      agentLaunchFixture(AGENT_TASK, 'The inferred parent contexts conflict.'),
      shownWorktree('agent-task')
    )

    await run(
      'worktree create --repo id:repo-1 --name agent-task --agent codex --model gpt-5.5 --effort high --prompt hi --setup run --json',
      '/tmp/repo/src'
    )

    expect(callMock).toHaveBeenNthCalledWith(
      3,
      'agent.launchReplay',
      launchParams({
        target: {
          kind: 'create-worktree',
          create: createParams('agent-task', {
            setupDecision: 'run',
            cwdParentWorktree: 'id:repo-1::/tmp/repo'
          })
        },
        agent: 'codex',
        prompt: { text: 'hi', delivery: 'submit' },
        sessionOptions: { model: 'gpt-5.5', effort: 'high' }
      })
    )
    expect(callMock).toHaveBeenNthCalledWith(4, 'worktree.show', { worktree: `id:${AGENT_TASK}` })
    const { result } = loggedJson()
    expect(result.worktree.path).toBe('/tmp/repo/agent-task')
    expect(result.launch.outcome).toEqual({ kind: 'terminal', handle: 'term_1' })
    expect(result.launch.warning).toBe('The inferred parent contexts conflict.')
  })

  it('starts a chat worktree on the named engine through agent.launch', async () => {
    queue(
      ok(listing(worktree())),
      agentLaunchChatHostFixture(),
      agentLaunchChatFixture('repo-1::/tmp/repo/chat-task'),
      shownWorktree('chat-task')
    )

    await run(
      'worktree create --repo id:repo-1 --name chat-task --agent chat --engine codex --json',
      '/tmp/repo/src'
    )

    expect(callMock).toHaveBeenNthCalledWith(
      3,
      'agent.launchReplay',
      expect.objectContaining({ agent: 'chat', engine: 'codex', launchSource: 'cli' })
    )
    expect(calledMethods()).not.toContain('worktree.create')
    expect(loggedJson().result.launch.outcome.kind).toBe('structured')
  })

  it('refuses a chat on a host without agent.launch rather than creating a terminal', async () => {
    queue(ok(listing(worktree())), ok({ capabilities: [] }))

    await run(
      'worktree create --repo id:repo-1 --name chat-task --agent chat --engine codex --json',
      '/tmp/repo/src'
    )

    expect(loggedJson().error.code).toBe('incompatible_runtime')
    expect(calledMethods()).not.toContain('worktree.create')
  })

  it.each([
    ['--engine without --agent', '--engine claude --json', '--engine requires --agent'],
    ['prompt without agent', '--prompt hi --json', '--prompt requires --agent'],
    [
      'contradictory setup flags',
      '--run-hooks --setup skip --json',
      'Choose either --run-hooks or --setup run'
    ]
  ])('rejects %s on worktree.create', async (_name, flags, message) => {
    await expectUsageError(`worktree create --repo id:repo-1 --name child ${flags}`, message)
  })

  it('rejects an empty retry identity before creating a worktree', async () => {
    await run('worktree create --repo id:repo-1 --name task --agent codex --retry-launch= --json')

    expect(process.exitCode).toBe(2)
    expect(loggedJson().error).toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('--retry-launch')
    })
    expect(callMock).not.toHaveBeenCalled()
  })

  it.each([
    { capabilities: [] },
    { capabilities: ['agent.launch.v2'] },
    { capabilities: ['agent.launch.v2', 'agent.launch.local-presentation.v1'] }
  ])(
    'falls back to the startup terminal when the host lacks a required launch capability: $capabilities',
    async ({ capabilities }) => {
      queue(
        ok(listing(worktree())),
        ok({ capabilities }),
        ok({ worktree: worktree('/tmp/repo/agent-task'), lineage: null, warnings: [] })
      )

      await run(
        'worktree create --name agent-task --agent codex --prompt hi --activate --json',
        '/tmp/repo/src'
      )

      expect(callMock).toHaveBeenNthCalledWith(
        3,
        'worktree.create',
        createParams('agent-task', {
          activate: true,
          navigation: 'host',
          cwdParentWorktree: 'id:repo-1::/tmp/repo',
          startupAgent: 'codex',
          startupPrompt: 'hi',
          launchSource: 'cli'
        })
      )
    }
  )

  it('rejects unknown agents on worktree.create', async () => {
    await run('worktree create --repo id:repo-1 --name child --agent wat --json')

    expect(callMock).not.toHaveBeenCalled()
    expect(loggedJson()).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: 'Unknown TUI agent "wat"'
      }
    })
    expect(process.exitCode).toBe(2)
  })

  it.each([
    ['--agent', 'Missing value for --agent'],
    ['--agent codex --prompt', '--prompt requires a value'],
    ['--setup', 'Missing value for --setup']
  ])('rejects %s without a value on worktree.create', async (flags, message) => {
    await run(`worktree create --repo id:repo-1 --name child ${flags}`)

    expect(calledMethods()).not.toContain('worktree.create')
    expect(stderr()).toContain(message)
  })
})
