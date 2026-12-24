import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../shared/protocol-version'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import { createAvatarRpcPort, createUserItemActionRunner } from './avatar-rpc-dispatch'
import { callRuntimeEnvironment as callAvatarRuntimeEnvironment } from './avatar-orchestration-transport'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

vi.mock('../ipc/runtime-environments/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: vi.fn()
}))
vi.mock('../runtime/rpc/methods', async () => ({
  ALL_RPC_METHODS: (await import('../runtime/rpc/methods/orchestration/messaging/message-methods'))
    .ORCHESTRATION_MESSAGE_METHODS
}))

const databases: OrchestrationDb[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(callRuntimeEnvironment).mockReset()
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function harness() {
  const database = new OrchestrationDb(':memory:')
  databases.push(database)
  const runtime = new QuirkyRuntimeService()
  runtime.setOrchestrationDb(database)
  const paneKey = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_coord' ? paneKey : null
  )
  const run = database.createRun({
    objective: 'Coordinate the work',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: paneKey
  })
  const routing = {
    runtime,
    userDataPath: '/nonexistent/avatar-rpc-dispatch-test',
    sessionId: () => 'agent-session-0123456789abcdef0123456789abcdef'
  }
  const dispatcher = new RpcDispatcher({ runtime })
  vi.mocked(callRuntimeEnvironment).mockImplementation(
    async (_path, _environment, method, params, _timeout, _revision, envelope) =>
      dispatcher.dispatch(
        { id: 'remote-avatar-test', authToken: '', method, params, ...envelope },
        { caller: { kind: 'paired-device', deviceId: 'desktop-test' } }
      )
  )
  return { database, run, routing }
}

describe('avatar orchestration transport', () => {
  it.each([
    ['avatar', AVATAR_LOCAL_HOST_ID],
    ['avatar', 'runtime:paired-test'],
    ['user action', AVATAR_LOCAL_HOST_ID],
    ['user action', 'runtime:paired-test']
  ])('lets a %s mutation take effect on %s through the contract fence', async (caller, hostId) => {
    const { database, run, routing } = harness()
    const call =
      caller === 'avatar'
        ? createAvatarRpcPort(routing).call
        : createUserItemActionRunner(routing, { caller: DESKTOP_RPC_CALLER })
    const created = z.object({ task: z.object({ id: z.string() }) }).parse(
      await call(hostId, 'orchestration.taskCreate', {
        spec: 'Implement the change',
        run: run.id,
        callerTerminalHandle: 'term_coord'
      })
    )
    expect(database.getTask(created.task.id)).toMatchObject({
      spec: 'Implement the change',
      status: 'ready',
      run_id: run.id
    })

    await call(hostId, 'orchestration.taskUpdate', {
      id: created.task.id,
      status: 'completed',
      result: 'Change implemented',
      run: run.id,
      callerTerminalHandle: 'term_coord'
    })
    expect(database.getTask(created.task.id)).toMatchObject({
      status: 'completed',
      result: 'Change implemented'
    })
    expect(await call(hostId, 'orchestration.taskList', { run: run.id })).toMatchObject({
      count: 1,
      tasks: [{ id: created.task.id, status: 'completed' }]
    })
  })

  it('preserves the caller timeout while delivering a remote mutation through the contract fence', async () => {
    const { database, run, routing } = harness()
    const params = {
      spec: 'Implement the change',
      run: run.id,
      callerTerminalHandle: 'term_coord'
    }

    const response = await callAvatarRuntimeEnvironment(
      routing.userDataPath,
      'paired-test',
      'orchestration.taskCreate',
      params,
      45_000
    )

    expect(response.ok).toBe(true)
    expect(database.listTasks({ runId: run.id })).toMatchObject([
      { spec: 'Implement the change', status: 'ready' }
    ])
    expect(callRuntimeEnvironment).toHaveBeenCalledWith(
      routing.userDataPath,
      'paired-test',
      'orchestration.taskCreate',
      params,
      45_000,
      undefined,
      { orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION }
    )
  })

  it('keeps reads on the ordinary transport without an orchestration envelope', async () => {
    const { run, routing } = harness()
    const params = { run: run.id }

    const response = await callAvatarRuntimeEnvironment(
      routing.userDataPath,
      'paired-test',
      'orchestration.taskList',
      params,
      45_000
    )

    expect(response).toMatchObject({ ok: true, result: { count: 0, tasks: [] } })
    expect(callRuntimeEnvironment).toHaveBeenCalledWith(
      routing.userDataPath,
      'paired-test',
      'orchestration.taskList',
      params,
      45_000
    )
  })

  it('preserves the coordinator fence instead of treating a contract version as authority', async () => {
    const { database, run, routing } = harness()
    await expect(
      createAvatarRpcPort(routing).call(AVATAR_LOCAL_HOST_ID, 'orchestration.taskCreate', {
        spec: 'Unbound work',
        run: run.id
      })
    ).rejects.toMatchObject({ code: 'run_required' })
    expect(database.listTasks({ runId: run.id })).toEqual([])
  })
})
