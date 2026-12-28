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
  streamMock,
  useCli,
  worktree
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'
import { okFixture, queueFixtures } from './test-fixtures'
import {
  agentLaunchChatFixture,
  agentLaunchChatHostFixture,
  agentLaunchFixture,
  agentLaunchHostFixture,
  agentLaunchNoChatHostFixture,
  agentLaunchPiBoltChatFixture
} from './agent-launch-test-fixtures'
import { PI_BOLT_AGENT_ID } from '../shared/plugins/pi-bolt-agent-id'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY } from '../shared/structured-agent-session-surface-capabilities'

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
const launchSettings = (
  options: {
    disabled?: readonly string[]
    defaultTuiAgent?: unknown
    piBoltEnabled?: boolean
    piBoltDefault?: boolean
  } = {}
) =>
  ok({
    settings: {
      disabledTuiAgents: [...(options.disabled ?? [])],
      defaultTuiAgent: options.defaultTuiAgent ?? null,
      // The host projects these only when pertinent: piBoltEnabled when turned off,
      // piBoltDefault when selected as the default.
      ...(options.piBoltEnabled !== undefined ? { piBoltEnabled: options.piBoltEnabled } : {}),
      ...(options.piBoltDefault ? { piBoltDefault: true } : {})
    }
  })
const olderHostStatus = () => ok({ capabilities: [] })
const availabilityHostStatus = () =>
  ok({ capabilities: [STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY] })
const registeredAgents = (agents: readonly string[]) =>
  ok({
    agents: agents.map((agent) => ({
      agent,
      capabilities: { rewind: false, compact: false, contextUsage: false, imagePrompts: false }
    }))
  })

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

  it('starts Pi-Bolt directly as a chat on a chat-provider host, with its model and effort', async () => {
    queue(agentLaunchChatHostFixture(), launchSettings(), agentLaunchPiBoltChatFixture(WORKTREE_ID))

    await run(launch('--agent pi-bolt --model provider/model-x --effort high --prompt Review'))

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      launchParams({
        agent: 'chat',
        engine: PI_BOLT_AGENT_ID,
        prompt: { text: 'Review', delivery: 'submit' },
        sessionOptions: { model: 'provider/model-x', effort: 'high' }
      })
    )
    expect(callMock).not.toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({ surface: 'terminal' })
    )
    expect(logged()).toContain('agent: chat (pi-bolt)')
  })

  it('starts Pi-Bolt by its registered id as engine plus surface on a surface host', async () => {
    queue(agentLaunchHostFixture(), launchSettings(), agentLaunchPiBoltChatFixture(WORKTREE_ID))

    await run(launch(`--agent ${PI_BOLT_AGENT_ID} --json`))

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      launchParams({ agent: PI_BOLT_AGENT_ID, surface: 'chat' })
    )
    expect(callMock).not.toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({ engine: expect.anything() })
    )
  })

  it.each([['--agent chat --engine pi-bolt'], [`--agent chat --engine ${PI_BOLT_AGENT_ID}`]])(
    'keeps %s working as a Pi-Bolt chat',
    async (flags) => {
      queue(
        agentLaunchChatHostFixture(),
        launchSettings(),
        agentLaunchPiBoltChatFixture(WORKTREE_ID)
      )

      await run(launch(`${flags} --json`))

      expect(callMock).toHaveBeenCalledWith(
        'agent.launchReplay',
        launchParams({ agent: 'chat', engine: PI_BOLT_AGENT_ID })
      )
    }
  )

  it('refuses Pi-Bolt on a host that cannot start a chat, rather than starting a terminal', async () => {
    queue(agentLaunchNoChatHostFixture(), launchSettings())

    const output = await runRefused(launch('--agent pi-bolt --json'))

    expect(JSON.parse(output).error).toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('cannot start Pi-Bolt as a chat')
    })
    expect(launchCalls()).toEqual([])
  })

  it('refuses a Pi-Bolt turned off in provider settings before launching', async () => {
    queue(agentLaunchChatHostFixture(), launchSettings({ piBoltEnabled: false }))

    const output = await runRefused(launch('--agent pi-bolt --json'))

    expect(JSON.parse(output).error).toMatchObject({
      code: 'agent_unconfigured',
      message: 'Agent pi-bolt is disabled. Choose an enabled agent.'
    })
    expect(launchCalls()).toEqual([])
  })

  it('ignores disabledTuiAgents for Pi-Bolt, which that list never names', async () => {
    queue(
      agentLaunchChatHostFixture(),
      launchSettings({ disabled: [PI_BOLT_AGENT_ID] }),
      agentLaunchPiBoltChatFixture(WORKTREE_ID)
    )

    await run(launch('--agent pi-bolt --json'))

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      launchParams({ agent: 'chat', engine: PI_BOLT_AGENT_ID })
    )
  })

  it.each([
    ['--agent pi-bolt --surface terminal', 'Pi-Bolt runs only as a chat'],
    ['--agent pi-bolt --engine pi-bolt', '--engine requires --agent chat'],
    ['--agent pi-bolt --effort high', '--effort requires --model'],
    ['--agent pi-bolt --model provider/model-x --effort turbo', 'does not support effort'],
    ['--agent chat --engine pi-bolt --surface terminal', '--surface terminal cannot start a chat'],
    ['--agent other-p0123456789', 'Unknown TUI agent'],
    ['--agent chat --engine other-p0123456789', 'Unknown TUI agent']
  ])('refuses %s before launching', async (flags, message) => {
    await expectUsageError(launch(`${flags} --json`), message)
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

  it('starts a Pi-Bolt worktree directly as a chat, with its model and effort', async () => {
    queue(
      ok(listing(worktree())),
      agentLaunchChatHostFixture(),
      launchSettings(),
      agentLaunchPiBoltChatFixture('repo-1::/tmp/repo/pi-task'),
      shownWorktree('pi-task')
    )

    await run(
      'worktree create --repo id:repo-1 --name pi-task --agent pi-bolt --model provider/model-x --effort high --json',
      '/tmp/repo/src'
    )

    expect(callMock).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({
        agent: 'chat',
        engine: PI_BOLT_AGENT_ID,
        sessionOptions: { model: 'provider/model-x', effort: 'high' },
        launchSource: 'cli'
      })
    )
    expect(calledMethods()).not.toContain('worktree.create')
    expect(loggedJson().result.launch.outcome.kind).toBe('structured')
  })

  it('refuses Pi-Bolt rather than falling back to a startup terminal on an older host', async () => {
    queue(ok(listing(worktree())), ok({ capabilities: ['agent.launch.v2'] }))

    await run('worktree create --repo id:repo-1 --name pi-task --agent pi-bolt --json')

    expect(loggedJson().error).toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('cannot start Pi-Bolt as a chat')
    })
    expect(calledMethods()).not.toContain('worktree.create')
    expect(calledMethods()).not.toContain('agent.launchReplay')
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

describe('quirky cli agent installed and models', () => {
  useCli()

  const piBoltCatalog = () =>
    ok({
      origin: 'probe',
      fetchedAt: 1,
      models: [
        { id: 'provider/model-x', label: 'Model X', isDefault: true, efforts: ['high'] },
        { id: 'provider/model-y', label: 'Model Y', efforts: [] }
      ]
    })

  it.each([['--agent pi-bolt'], [`--agent ${PI_BOLT_AGENT_ID}`]])(
    'lists Pi-Bolt models from the host for %s',
    async (flags) => {
      queue(piBoltCatalog())

      await run(`agent models ${flags} --json`)

      expect(callMock).toHaveBeenCalledWith('agentSession.modelCatalog', {
        agent: PI_BOLT_AGENT_ID
      })
      expect(loggedJson().result.agent).toBe(PI_BOLT_AGENT_ID)
      expect(loggedJson().result.models.map((model: { id: string }) => model.id)).toEqual([
        'provider/model-x',
        'provider/model-y'
      ])
    }
  )

  it('refuses Pi-Bolt models the host cannot list, rather than inventing a catalog', async () => {
    queue(ok({ origin: 'unknown', unavailable: { reason: 'cliMissing' } }))

    await runRefused(['agent', 'models', '--agent', 'pi-bolt', '--json'])

    expect(loggedJson().error).toMatchObject({
      code: 'model_catalog_unavailable',
      message: expect.stringContaining('The agent CLI is missing.')
    })
  })

  it('lists Pi-Bolt beside the detected agents when the host provides it', async () => {
    queue(
      ok(['codex']),
      launchSettings({ defaultTuiAgent: 'codex' }),
      registeredAgents([PI_BOLT_AGENT_ID]),
      olderHostStatus()
    )

    await run('agent installed --json')

    expect(loggedJson().result.agents).toEqual([
      { id: 'codex', name: 'Codex', default: true },
      { id: 'pi-bolt', name: 'Pi-Bolt', default: false }
    ])
  })

  it('marks Pi-Bolt default only from the piBoltDefault projection', async () => {
    queue(
      ok(['codex']),
      launchSettings({ piBoltDefault: true }),
      registeredAgents([PI_BOLT_AGENT_ID]),
      olderHostStatus()
    )

    await run('agent installed --json')

    expect(loggedJson().result.agents).toContainEqual({
      id: 'pi-bolt',
      name: 'Pi-Bolt',
      default: true
    })
  })

  it('prints Pi-Bolt in the installed text list', async () => {
    queue(
      ok(['codex']),
      launchSettings({ defaultTuiAgent: 'codex' }),
      registeredAgents([PI_BOLT_AGENT_ID]),
      olderHostStatus()
    )

    await run('agent installed')

    expect(logged()).toContain('pi-bolt')
    expect(logged()).toContain('Pi-Bolt')
  })

  it.each([
    ['available', 'available'],
    ['unknown', 'unknown']
  ])('lists Pi-Bolt when its authoritative availability is %s', async (_name, state) => {
    streamMock.mockImplementationOnce(
      async (_method: string, _params: unknown, onFrame: (frame: unknown) => void) => {
        onFrame({ type: 'availability', agents: [{ agent: PI_BOLT_AGENT_ID, state }] })
      }
    )
    queue(
      ok(['codex']),
      launchSettings(),
      registeredAgents([PI_BOLT_AGENT_ID]),
      availabilityHostStatus()
    )

    await run('agent installed --json')

    expect(streamMock).toHaveBeenCalledWith(
      'agentSession.subscribeAvailability',
      {},
      expect.any(Function),
      expect.objectContaining({ timeoutMs: expect.any(Number) })
    )
    expect(loggedJson().result.agents.map((agent: { id: string }) => agent.id)).toEqual([
      'codex',
      'pi-bolt'
    ])
  })

  it('leaves out Pi-Bolt its host refuses in authoritative availability', async () => {
    streamMock.mockImplementationOnce(
      async (_method: string, _params: unknown, onFrame: (frame: unknown) => void) => {
        onFrame({
          type: 'availability',
          agents: [{ agent: PI_BOLT_AGENT_ID, state: 'refused', reason: 'agent' }]
        })
      }
    )
    queue(
      ok(['codex']),
      launchSettings(),
      registeredAgents([PI_BOLT_AGENT_ID]),
      availabilityHostStatus()
    )

    await run('agent installed --json')

    expect(loggedJson().result.agents.map((agent: { id: string }) => agent.id)).toEqual(['codex'])
  })

  it.each([
    ['ssh:box-1', false],
    ['runtime:server-1', false],
    ['local', true]
  ])('lists Pi-Bolt for a %s worktree only when it runs on this host', async (hostId, listed) => {
    queue(
      ok({ worktree: { ...worktree(), hostId } }),
      ok(['codex']),
      launchSettings(),
      registeredAgents([PI_BOLT_AGENT_ID]),
      ...(listed ? [olderHostStatus()] : [])
    )

    await run(`agent installed --worktree id:${WORKTREE_ID} --json`)

    expect(loggedJson().result.agents.map((agent: { id: string }) => agent.id)).toEqual(
      listed ? ['codex', 'pi-bolt'] : ['codex']
    )
  })

  it.each([
    [
      'a Pi-Bolt turned off in provider settings',
      launchSettings({ piBoltEnabled: false }),
      registeredAgents([PI_BOLT_AGENT_ID])
    ],
    [
      'a Pi-Bolt another plugin registers',
      launchSettings(),
      registeredAgents(['other-p0123456789'])
    ],
    ['no Pi-Bolt on the host', launchSettings(), registeredAgents(['claude'])]
  ])('leaves out %s from agent installed', async (_name, settings, agents) => {
    queue(ok(['codex']), settings, agents)

    await run('agent installed --json')

    expect(loggedJson().result.agents.map((agent: { id: string }) => agent.id)).toEqual(['codex'])
  })
})
