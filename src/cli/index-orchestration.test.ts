import { describe, expect, it, vi } from 'vitest'
import { callMock, expectUsageError, loggedJson, reply, run, useCli } from './cli-main-fixture'

const DISPATCH = 'orchestration dispatch --task task_1 --to term_worker --inject'
const dispatched = () => ({
  dispatch: { id: 'ctx_1', task_id: 'task_1', status: 'dispatched' }
})

describe('quirky cli orchestration', () => {
  useCli()

  it('formats group orchestration sends in text mode', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_sender'
    reply({ messages: [{ id: 'msg_1' }, { id: 'msg_2' }], recipients: 2 })

    await run('orchestration send --to @all --subject hello')

    expect(callMock).toHaveBeenCalledWith('orchestration.send', {
      from: 'term_sender',
      to: '@all',
      subject: 'hello',
      body: undefined,
      type: undefined,
      priority: undefined,
      threadId: undefined,
      payload: undefined,
      devMode: false
    })
    expect(console.log).toHaveBeenCalledWith('Sent 2 messages to 2 recipients')
  })

  it("refuses an agent session's caller flag naming another caller before any request", async () => {
    // One chokepoint for every verb: the spec says which flag names the caller.
    vi.stubEnv('QUIRKY_AGENT_SESSION_ID', 'f7a1c0de-1111-4222-8333-444455556666')

    await run('orchestration check --terminal term_sibling --json')

    expect(callMock).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
    expect(loggedJson()).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
  })

  it('rejects no-flag orchestration reset before calling the runtime', async () => {
    await run('orchestration reset')

    expect(callMock).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
  })

  it.each([
    ['--all', { all: true, tasks: undefined, messages: undefined }, 'all'],
    ['--tasks', { all: undefined, tasks: true, messages: undefined }, 'tasks'],
    ['--messages', { all: undefined, tasks: undefined, messages: true }, 'messages']
  ])('passes the explicit %s reset flag through', async (flag, params, reset) => {
    reply({ reset })

    await run(`orchestration reset ${flag}`)

    expect(callMock).toHaveBeenCalledWith('orchestration.reset', params)
  })

  it.each(['--tasks --messages', '--all --tasks'])(
    'rejects conflicting reset scopes %s',
    async (flags) => {
      await run(`orchestration reset ${flags}`)

      expect(callMock).not.toHaveBeenCalled()
      expect(process.exitCode).toBe(2)
    }
  )

  it('rejects unknown task-update status with an enum-aware error', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_coord'

    await expectUsageError(
      'orchestration task-update --id task_x --status complete',
      "invalid status 'complete'"
    )
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('pending, ready, dispatched, completed, failed, blocked')
    )
  })

  it('passes the caller terminal handle through orchestration task-create', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_creator'
    reply({ task: { id: 'task_1', status: 'ready' } })

    await run([
      'orchestration',
      'task-create',
      '--spec',
      'spawn child workspace',
      '--task-title',
      'Child workspace',
      '--display-name',
      'Spawn child workspace'
    ])

    expect(callMock).toHaveBeenCalledWith('orchestration.taskCreate', {
      spec: 'spawn child workspace',
      taskTitle: 'Child workspace',
      displayName: 'Spawn child workspace',
      deps: undefined,
      parent: undefined,
      callerTerminalHandle: 'term_creator'
    })
  })

  it('passes dev mode to injected orchestration dispatches', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_sender'
    process.env.QUIRKY_USER_DATA_PATH = '/tmp/quirky-dev'
    reply(dispatched())

    await run(DISPATCH)

    expect(callMock).toHaveBeenCalledWith('orchestration.dispatch', {
      task: 'task_1',
      to: 'term_worker',
      from: 'term_sender',
      inject: true,
      devMode: true
    })
  })

  it('passes dev mode from an explicit dev CLI marker with a custom profile path', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_sender'
    process.env.QUIRKY_USER_DATA_PATH = '/tmp/federation-acceptance-profile'
    process.env.QUIRKY_DEV_CLI_INVOCATION = '1'
    reply(dispatched())

    await run(DISPATCH)

    expect(callMock).toHaveBeenCalledWith(
      'orchestration.dispatch',
      expect.objectContaining({ devMode: true })
    )
  })
})
