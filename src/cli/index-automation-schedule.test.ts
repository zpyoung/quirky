import { describe, expect, it } from 'vitest'
import {
  callMock,
  expectUsageError,
  listing,
  loggedJson,
  stdout,
  reply,
  run,
  useCli,
  worktree
} from './cli-main-fixture'
import {
  localRepoDestinationFixtures,
  queueFixtures,
  workspaceDestinationFixtures
} from './test-fixtures'
import { AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY } from '../shared/protocol-version'

const createArgs = (name: string, flags: string[]) => [
  ...'automations create --provider codex'.split(' '),
  '--name',
  name,
  '--prompt',
  'Review open changes',
  ...flags,
  '--json'
]
const automation = (name = 'Daily review') => ({ automation: { id: 'auto-1', name } })

describe('quirky cli automation schedule flags', () => {
  useCli()

  it.each([
    [
      'an out-of-range --day',
      createArgs('Weekly review', ['--trigger', 'weekly', '--day', '7']),
      '--day must be an integer from 0 to 6'
    ],
    [
      '--day on the daily preset',
      createArgs('Daily review', ['--trigger', 'daily', '--day', '2']),
      '--day can only be used with the weekly automation preset'
    ],
    [
      '--time on a custom cron',
      createArgs('Daily review', ['--trigger', '0 9 * * *', '--time', '10:30']),
      '--time can only be used with preset automation triggers'
    ],
    [
      '--time on the hourly preset',
      createArgs('Daily review', ['--trigger', 'hourly', '--time', '10:30']),
      '--time cannot be used with the hourly automation preset'
    ],
    [
      'a bare --time on create',
      createArgs('Daily review', ['--trigger', 'daily', '--time']),
      '--time must use HH:MM format'
    ],
    [
      'a bare --time on edit',
      'automations edit auto-1 --trigger daily --time --json'.split(' '),
      '--time must use HH:MM format'
    ],
    [
      'a schedule modifier without a schedule flag on edit',
      'automations edit auto-1 --day 7 --json'.split(' '),
      '--day requires --trigger or --schedule'
    ]
  ])('rejects %s before calling the runtime', async (_name, argv, message) => {
    await expectUsageError(argv, message)
  })
})

describe('quirky cli automation ids and session reuse', () => {
  useCli()

  it('passes positional automation ids to edit, remove, run, and show', async () => {
    reply(
      automation('Paused'),
      automation('Paused'),
      automation('Paused'),
      { removed: true, id: 'auto-1' },
      automation('Paused'),
      {
        run: {
          id: 'run-1',
          automationId: 'auto-1',
          title: 'Paused run 1',
          status: 'dispatching',
          trigger: 'manual',
          scheduledFor: 1,
          workspaceId: null,
          sessionKind: 'terminal',
          chatSessionId: null,
          terminalSessionId: null,
          outputSnapshot: null,
          usage: null,
          error: null,
          startedAt: null,
          dispatchedAt: null,
          createdAt: 1
        }
      },
      automation('Paused')
    )

    await run('automations edit auto-1 --disabled --json')
    await run('automations remove auto-1 --json')
    await run('automations run auto-1 --json')
    await run('automations show auto-1 --json')

    const byId = { id: 'auto-1' }
    expect(callMock).toHaveBeenNthCalledWith(1, 'automation.show', byId)
    expect(callMock).toHaveBeenNthCalledWith(2, 'automation.update', {
      id: 'auto-1',
      updates: {
        name: undefined,
        prompt: undefined,
        agentId: undefined,
        repo: undefined,
        workspace: undefined,
        workspaceMode: undefined,
        baseBranch: undefined,
        timezone: undefined,
        enabled: false,
        missedRunGraceMinutes: undefined
      }
    })
    expect(callMock).toHaveBeenNthCalledWith(3, 'automation.show', byId)
    expect(callMock).toHaveBeenNthCalledWith(4, 'automation.delete', byId)
    expect(callMock).toHaveBeenNthCalledWith(5, 'automation.show', byId)
    expect(callMock).toHaveBeenNthCalledWith(6, 'automation.runNow', byId)
    expect(callMock).toHaveBeenNthCalledWith(7, 'automation.show', byId)
  })

  it('rejects ambiguous positional and flag automation ids before dispatch', async () => {
    await run('automations show auto-1 --id auto-2 --json')

    expect(callMock).not.toHaveBeenCalled()
    expect(console.log).toHaveBeenCalledTimes(1)
    expect(loggedJson()).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: 'Pass --id either positionally or as a flag, not both.'
      }
    })
    expect(process.exitCode).toBe(2)
  })

  it('passes automation session reuse flags through create and edit', async () => {
    reply(listing(worktree('/tmp/repo/feature', 'feature/foo')))
    queueFixtures(callMock, ...workspaceDestinationFixtures())
    reply(automation(), automation(), automation())

    await run(
      createArgs('Daily review', [
        '--trigger',
        'daily',
        '--workspace',
        'current',
        '--reuse-session'
      ]),
      '/tmp/repo/feature/src'
    )
    await run('automations edit auto-1 --fresh-session --json')

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.list', { limit: 10_000 })
    expect(callMock).toHaveBeenNthCalledWith(
      4,
      'automation.create',
      expect.objectContaining({
        workspace: 'id:repo-1::/tmp/repo/feature',
        workspaceMode: 'existing',
        reuseSession: true
      })
    )
    expect(callMock).toHaveBeenNthCalledWith(5, 'automation.show', { id: 'auto-1' })
    expect(callMock).toHaveBeenNthCalledWith(6, 'automation.update', {
      id: 'auto-1',
      updates: expect.objectContaining({ reuseSession: false })
    })
  })

  it('rejects conflicting automation session reuse flags', async () => {
    await expectUsageError(
      'automations edit auto-1 --reuse-session --fresh-session --json',
      'Use either --reuse-session or --fresh-session, not both.'
    )
  })
})

describe('quirky cli automation source context', () => {
  useCli()

  const create = (sourceContext: string) =>
    createArgs('GPU task review', [
      '--trigger',
      'daily',
      '--repo',
      'id:repo-gpu',
      '--source-context',
      sourceContext
    ])

  it('passes automation source context JSON through create', async () => {
    const sourceContext = {
      kind: 'task-source',
      provider: 'github',
      projectId: 'github:stablyai/orca',
      hostId: 'runtime:gpu',
      projectHostSetupId: 'setup-gpu',
      repoId: 'repo-gpu',
      providerIdentity: { provider: 'github', owner: 'stablyai', repo: 'quirky' },
      accountLabel: 'gpu-bot'
    }
    queueFixtures(callMock, ...localRepoDestinationFixtures('repo-gpu'))
    reply(automation('GPU task review'))

    await run(create(JSON.stringify(sourceContext)))

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'automation.create',
      expect.objectContaining({ repo: 'id:repo-gpu', sourceContext })
    )
  })

  it('clears automation source context on edit with null', async () => {
    reply(automation('GPU task review'), automation('GPU task review'))

    await run('automations edit auto-1 --source-context null --json')

    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'automation.update',
      expect.objectContaining({
        id: 'auto-1',
        updates: expect.objectContaining({ sourceContext: null })
      })
    )
  })

  it('rejects invalid automation source context JSON before calling the runtime', async () => {
    await expectUsageError(create('{nope'), '--source-context must be valid JSON')
  })
})

describe('quirky cli automation extra agent args', () => {
  useCli()

  const EDIT = 'automations edit auto-1'

  it('sends the exact text after confirming the runtime applies it', async () => {
    reply(
      { capabilities: [AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY] },
      automation(),
      automation()
    )

    await run([...EDIT.split(' '), '--extra-agent-args=--model opus --add-dir "a b"', '--json'])

    expect(callMock).toHaveBeenNthCalledWith(1, 'status.get')
    expect(callMock).toHaveBeenNthCalledWith(3, 'automation.update', {
      id: 'auto-1',
      updates: expect.objectContaining({ extraAgentArgs: '--model opus --add-dir "a b"' })
    })
  })

  it('clears with an explicit empty value without a capability probe', async () => {
    reply(automation(), automation())

    await run(`${EDIT} --extra-agent-args= --json`)

    expect(callMock).toHaveBeenNthCalledWith(2, 'automation.update', {
      id: 'auto-1',
      updates: expect.objectContaining({ extraAgentArgs: '' })
    })
  })

  it('refuses nonempty extras on a runtime that would drop them', async () => {
    reply({ capabilities: [] })

    await run([...EDIT.split(' '), '--extra-agent-args=--model opus', '--json'])

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(stdout()).toContain('Update Quirky on this host to use extra arguments.')
  })
})
