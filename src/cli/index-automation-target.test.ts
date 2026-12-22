import { describe, expect, it } from 'vitest'
import {
  callMock,
  calledMethods,
  expectUsageError,
  lastJson,
  listEnvironmentsMock,
  listing,
  reply,
  run,
  runtimeClientConstructorMock,
  stdout,
  useCli,
  worktree
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'
import {
  localRepoDestinationFixtures,
  okFixture,
  queueFixtures,
  workspaceDestinationFixtures
} from './test-fixtures'
import { AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY } from '../shared/protocol-version'

const WORKSPACE = 'id:repo-1::/tmp/repo/feature'
const SRC = '/tmp/repo/feature/src'
const DAILY_9AM = 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'
const BOTH_TARGETS = `--repo id:repo-1 --workspace ${WORKSPACE} --json`

const createArgs = (name: string, extra: string[] = []) => [
  ...'automations create --trigger daily --provider codex'.split(' '),
  '--name',
  name,
  '--prompt',
  'Review open changes',
  ...extra
]
const featureList = () => listing(worktree('/tmp/repo/feature', 'feature/foo'))
const automation = (extra: Record<string, unknown> = {}) => ({
  automation: { id: 'auto-1', name: 'Daily review', ...extra }
})
const gpu = {
  id: 'setup-gpu',
  projectId: 'github:stablyai/orca',
  hostId: 'runtime:gpu',
  repoId: 'repo-gpu',
  path: '/srv/quirky',
  displayName: 'Quirky',
  setupState: 'ready',
  setupMethod: 'legacy-repo',
  createdAt: 1,
  updatedAt: 1
}
const gpuRunContext = {
  kind: 'workspace-run',
  projectId: 'github:stablyai/orca',
  hostId: 'runtime:gpu',
  projectHostSetupId: 'setup-gpu',
  repoId: 'repo-gpu',
  path: '/srv/quirky'
}
const createParams = () => ({
  name: 'Daily review',
  prompt: 'Review open changes',
  precheck: undefined,
  agentId: 'codex',
  repo: undefined,
  workspace: WORKSPACE,
  workspaceMode: 'existing',
  baseBranch: undefined,
  reuseSession: undefined,
  timezone: undefined,
  enabled: undefined,
  missedRunGraceMinutes: undefined,
  rrule: DAILY_9AM,
  dtstart: expect.any(Number),
  destination: { selector: { kind: 'self' } }
})

describe('quirky cli automation targets', () => {
  useCli()

  it.each([
    ['the enclosing worktree by default', []],
    ['the cwd when --workspace active is explicit', ['--workspace', 'active']]
  ])('creates an automation for %s', async (_name, workspaceFlags) => {
    reply(featureList())
    queueFixtures(callMock, ...workspaceDestinationFixtures())
    reply(automation({ workspaceMode: 'existing', rrule: DAILY_9AM }))

    await run(createArgs('Daily review', [...workspaceFlags, '--json']), SRC)

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.list', { limit: 10_000 })
    expect(callMock).toHaveBeenNthCalledWith(4, 'automation.create', createParams())
  })

  it('resolves project and host flags for automation create', async () => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'gpu')
    const local = {
      ...gpu,
      id: 'setup-local',
      hostId: 'local',
      repoId: 'repo-local',
      path: '/tmp/quirky'
    }
    reply({ setups: [local, gpu] })
    queueFixtures(callMock, ...localRepoDestinationFixtures('repo-gpu'))
    reply(automation())

    await run(
      createArgs('GPU review', [
        '--project',
        'github:stablyai/orca',
        '--host',
        'runtime:gpu',
        '--json'
      ])
    )

    expect(runtimeClientConstructorMock).toHaveBeenCalledWith(null, 'gpu')
    expect(callMock).toHaveBeenNthCalledWith(1, 'projectHostSetup.list')
    expect(callMock).toHaveBeenNthCalledWith(
      3,
      'automation.create',
      expect.objectContaining({
        repo: 'id:repo-gpu',
        runContext: gpuRunContext,
        workspace: undefined,
        workspaceMode: 'new_per_run'
      })
    )
  })

  it('resolves project-host-setup flags for automation edit with explicit run context', async () => {
    reply({ setups: [gpu] }, automation())
    queueFixtures(callMock, ...localRepoDestinationFixtures('repo-gpu'))
    reply(automation())

    await run('automations edit auto-1 --project-host-setup setup-gpu --json')

    expect(callMock).toHaveBeenNthCalledWith(1, 'projectHostSetup.list')
    expect(callMock).toHaveBeenNthCalledWith(
      4,
      'automation.update',
      expect.objectContaining({
        id: 'auto-1',
        updates: expect.objectContaining({ repo: 'id:repo-gpu', runContext: gpuRunContext })
      })
    )
  })

  it('resolves explicit automation edit workspace current from cwd', async () => {
    reply(featureList(), automation())
    queueFixtures(callMock, ...workspaceDestinationFixtures())
    reply(automation())

    await run('automations edit auto-1 --workspace current --enabled --json', SRC)

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.list', { limit: 10_000 })
    expect(callMock).toHaveBeenNthCalledWith(5, 'automation.update', {
      id: 'auto-1',
      updates: {
        name: undefined,
        prompt: undefined,
        precheck: undefined,
        agentId: undefined,
        repo: undefined,
        workspace: WORKSPACE,
        workspaceMode: undefined,
        baseBranch: undefined,
        reuseSession: undefined,
        timezone: undefined,
        enabled: true,
        missedRunGraceMinutes: undefined
      },
      destination: { selector: { kind: 'self' } }
    })
  })

  it.each([
    [
      'create with both repo and workspace targets',
      createArgs('Daily review', BOTH_TARGETS.split(' ')),
      'Use either --repo or --workspace, not both.'
    ],
    [
      'edit with both repo and workspace targets',
      `automations edit auto-1 ${BOTH_TARGETS}`.split(' '),
      'Use either --repo or --workspace, not both.'
    ],
    [
      'create --enabled with a string value',
      createArgs('Daily review', '--repo id:repo-1 --enabled false --json'.split(' ')),
      '--enabled does not take a value'
    ],
    [
      'create --disabled with a string value',
      createArgs('Daily review', '--repo id:repo-1 --disabled false --json'.split(' ')),
      '--disabled does not take a value'
    ]
  ])('rejects automation %s', async (_name, argv, message) => {
    await expectUsageError(argv, message)
  })
})

describe('automation setup CLI contract', () => {
  useCli()

  const supported = () => ({ capabilities: [AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY] })
  const setupCalls = () =>
    calledMethods().filter((method) =>
      ['status.get', 'automation.create', 'automation.update'].includes(String(method))
    )
  const newWorkspaceArgs = [
    ...'automations create --trigger daily --provider codex --repo id:repo-1'.split(' '),
    '--name',
    'Daily checks',
    '--prompt',
    'Check changes',
    '--json'
  ]
  const targetless = newWorkspaceArgs.filter((arg) => arg !== '--repo' && arg !== 'id:repo-1')
  const sentTo = (name: string) => callMock.mock.calls.find(([method]) => method === name)?.[1]

  it.each(['run', 'skip'])(
    'sends concrete create --setup %s on the existing wire',
    async (setup) => {
      reply(supported())
      queueFixtures(callMock, ...localRepoDestinationFixtures())
      reply({ automation: { id: 'a1', setupDecision: setup } })

      await run([...newWorkspaceArgs, '--setup', setup])

      expect(process.exitCode).not.toBe(1)
      expect(setupCalls()).toEqual(['status.get', 'automation.create'])
      expect(callMock).toHaveBeenLastCalledWith(
        'automation.create',
        expect.objectContaining({ setupDecision: setup, workspaceMode: 'new_per_run' })
      )
    }
  )

  it.each([
    [[...newWorkspaceArgs, '--setup', 'run']],
    [[...newWorkspaceArgs, '--setup', 'skip']],
    ['automations edit a1 --name Renamed --setup run --json'.split(' ')],
    ['automations edit a1 --name Renamed --setup skip --json'.split(' ')]
  ])('refuses %j before any write on a host without the setup contract', async (argv) => {
    reply({ capabilities: [] })

    await run(argv)

    expect(process.exitCode).toBe(1)
    expect(setupCalls()).toEqual(['status.get'])
    expect(lastJson().error.message).toBe(
      "This host's Quirky is too old for --setup on automations. Update Quirky on that host, or run the command without --setup."
    )
  })

  it('keeps an omitted create choice on the shipped skip fallback', async () => {
    queueFixtures(callMock, ...localRepoDestinationFixtures())
    reply({ automation: { id: 'a1' } })

    await run(newWorkspaceArgs)

    expect(setupCalls()).toEqual(['automation.create'])
    expect(callMock).toHaveBeenLastCalledWith(
      'automation.create',
      expect.not.objectContaining({ setupDecision: expect.anything() })
    )
  })

  it.each(['run', 'skip', undefined])(
    'edits with %s and preserves omission and owner fencing',
    async (setup) => {
      const owner = { selector: { kind: 'self' } }
      if (setup) {
        reply(supported())
      }
      reply(
        {
          automation: { id: 'a1', workspaceMode: 'new_per_run', setupDecision: 'run' },
          owner
        },
        { automation: { id: 'a1', setupDecision: setup ?? 'run' } }
      )

      await run([
        ...'automations edit a1 --name Renamed --json'.split(' '),
        ...(setup ? ['--setup', setup] : [])
      ])

      expect(process.exitCode).not.toBe(1)
      const update = sentTo('automation.update')
      if (setup) {
        expect(update.updates.setupDecision).toBe(setup)
        // The choice relies on the stored new-per-run mode, so the host re-checks it at the write.
        expect(update.expectedWorkspaceMode).toBe('new_per_run')
        expect(setupCalls()).toEqual(['status.get', 'automation.update'])
      } else {
        expect(update.updates).not.toHaveProperty('setupDecision')
        expect(update).not.toHaveProperty('expectedWorkspaceMode')
        expect(setupCalls()).toEqual(['automation.update'])
      }
      expect(callMock).toHaveBeenLastCalledWith(
        'automation.update',
        expect.objectContaining({ expectedOwner: owner })
      )
      expect(calledMethods().filter((method) => method === 'automation.show')).toHaveLength(1)
    }
  )

  it.each(['inherit', '', 'true'])(
    'rejects unsupported --setup=%s before a mutation',
    async (setup) => {
      await run([...newWorkspaceArgs, `--setup=${setup}`])

      expect(process.exitCode).toBe(2)
      expect(callMock).not.toHaveBeenCalled()
      expect(lastJson().error.message).toContain('--setup')
    }
  )

  it.each(
    [
      [...newWorkspaceArgs.slice(0, -1), '--workspace-mode', 'existing'],
      [...targetless, '--workspace', 'id:repo-1::/repo/worktree'],
      ['automations', 'edit', 'a1'],
      ['automations', 'edit', 'a1', '--workspace-mode', 'existing'],
      ['automations', 'edit', 'a1', '--workspace', 'id:repo-1::/repo/worktree']
    ].map((argv) => ({ argv }))
  )('rejects setup on an existing-workspace target: %j', async ({ argv }) => {
    callMock.mockResolvedValue(
      okFixture('read', {
        automation: { id: 'a1', workspaceMode: 'existing' },
        capabilities: [AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY]
      })
    )

    await run([...argv, '--setup', 'run', '--json'])

    expect(process.exitCode).toBe(2)
    expect(calledMethods()).not.toContain('automation.create')
    expect(calledMethods()).not.toContain('automation.update')
    // An explicit target or mode is the cause, so the message carries no current-worktree note.
    expect(lastJson().error.message).toBe(
      '--setup only applies to automations that create a new worktree per run, but this one runs in an existing worktree. Pass --workspace-mode new-per-run or omit --setup.'
    )
  })

  it('explains the refusal when create defaults to the current worktree', async () => {
    reply(featureList())

    await run([...targetless, '--setup', 'run'], '/tmp/repo/feature')

    expect(process.exitCode).toBe(2)
    expect(calledMethods()).toEqual(['worktree.list'])
    expect(lastJson().error.message).toBe(
      '--setup only applies to automations that create a new worktree per run, but this one runs in an existing worktree (with no target, create uses the current worktree). Pass --workspace-mode new-per-run or omit --setup.'
    )
  })

  it('accepts setup while switching an existing automation to new-per-run', async () => {
    reply(
      supported(),
      { automation: { id: 'a1', workspaceMode: 'existing' } },
      { automation: { id: 'a1', setupDecision: 'run' } }
    )

    await run('automations edit a1 --workspace-mode new-per-run --setup run --json')

    expect(callMock).toHaveBeenLastCalledWith(
      'automation.update',
      expect.objectContaining({
        updates: expect.objectContaining({ workspaceMode: 'new_per_run', setupDecision: 'run' })
      })
    )
    // An explicit switch is the user's own choice, so it carries no stored-mode precondition.
    expect(callMock.mock.calls.at(-1)?.[1]).not.toHaveProperty('expectedWorkspaceMode')
  })

  it.each(['create', 'edit'])('documents --setup and omission in %s help', async (command) => {
    await run(`automations ${command} --help`)

    expect(stdout()).toContain('--setup run|skip')
    expect(stdout()).toContain(command === 'create' ? 'omitted' : 'preserve')
  })
})
