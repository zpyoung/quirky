import '../unused-default-rpc-methods.test-fixture'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS } from '../../../../shared/agent-session-host-authority'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import { closeTestJournalHostDatabase } from '../../../native-chat/agent-session-journal/journal-host-database-test-support'
import { openTestAgentSessionRecordStore } from '../../agent-session-record-store-test-harness'
import type { AgentSessionRecordStore } from '../../agent-session-record-store'
import type { RpcContext, RpcMethod } from '../core'
import { buildRegistry } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { rpcContext, runtimeStub, setAgentLaunchRecordStore } from './agent-launch.test-fixture'
import { FOLDER_WORKSPACE_METHODS } from './folder-workspace'
import { WORKTREE_METHODS } from './worktree'

const methods = buildRegistry([...WORKTREE_METHODS, ...FOLDER_WORKSPACE_METHODS])
const owner: Partial<RpcContext> = {
  caller: { kind: 'paired-device', deviceId: 'owner-a' },
  pairedDeviceId: 'owner-a',
  clientKind: 'runtime'
}
const git = {
  repo: 'id:repo-a',
  repoHostId: 'ssh:source-a',
  parentWorktree: 'id:repo-a::/parent/a',
  name: 'created-a',
  setupDecision: 'run',
  startupAgent: 'codex',
  cliProvenanceRequest: {}
}
const folder = {
  projectGroupId: 'group-a',
  connectionId: 'source-a',
  folderPath: '/project/folder-a',
  name: 'created-a'
}

let stateDirectory: string
let store: AgentSessionRecordStore

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), 'quirky-workspace-create-'))
  store = await openTestAgentSessionRecordStore(stateDirectory)
  setAgentLaunchRecordStore(store)
})

afterEach(async () => {
  setAgentLaunchRecordStore(null)
  closeTestJournalHostDatabase(stateDirectory)
  await rm(stateDirectory, { recursive: true, force: true })
})

async function call(method: string, params: unknown, context: RpcContext) {
  const rpc = methods.get(method)
  if (!rpc || 'stream' in rpc) {
    throw new Error(`Missing unary method ${method}`)
  }
  const { handler, params: schema }: RpcMethod = rpc
  return handler(schema?.parse(params), context)
}

const cases = [
  { method: 'worktree.create', params: git, effect: 'createManagedWorktree' },
  { method: 'folderWorkspace.create', params: folder, effect: 'createFolderWorkspace' }
] as const

describe.each(cases)('$method', ({ method, params, effect }) => {
  it('joins an admitted create and replays the same receipt after reopening the scratch ledger', async () => {
    const runtime = runtimeStub({
      setupReceipt: {
        startupPolicy: 'start-immediately',
        state: 'running',
        terminalHandle: 'inert-setup'
      }
    })
    const context = rpcContext(runtime, owner)
    const operationId = createStructuredAgentSessionOperationId(randomUUID)
    const payload = { ...params, operationId }
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const pauseCreate = () => {
      entered.resolve()
      return resume.promise
    }
    if (effect === 'createManagedWorktree') {
      const execute = runtime.createManagedWorktree.getMockImplementation()!
      runtime.createManagedWorktree.mockImplementationOnce(async (input) => {
        await pauseCreate()
        return execute(input)
      })
    } else {
      const execute = runtime.createFolderWorkspace.getMockImplementation()!
      runtime.createFolderWorkspace.mockImplementationOnce(async (input) => {
        await pauseCreate()
        return execute(input)
      })
    }
    const first = call(method, payload, context)
    await Promise.race([
      entered.promise,
      first.then(() => {
        throw new Error('The first request finished before reaching its create boundary')
      })
    ])
    const resend = call(method, payload, context)
    const replay = call(`${method}Replay`, payload, context)
    resume.resolve()
    const expected = await first
    if (effect === 'createManagedWorktree') {
      expect(expected).toMatchObject({
        setupReceipt: { terminalHandle: 'inert-setup' },
        agentTerminalHandle: 'term_agent_first'
      })
      expect(runtime.createManagedWorktree).toHaveBeenCalledWith(
        expect.objectContaining({
          setupDecision: 'run',
          requireSavedSetupApproval: expect.objectContaining({ id: 'repo-1' })
        })
      )
    }
    await expect(resend).resolves.toEqual(expected)
    await expect(replay).resolves.toEqual(expected)

    closeTestJournalHostDatabase(stateDirectory)
    store = await openTestAgentSessionRecordStore(stateDirectory)
    setAgentLaunchRecordStore(store)
    const reopened = runtimeStub()
    const sameDevice = rpcContext(reopened, { ...owner, clientId: 'rotated-credential' })
    await expect(call(`${method}Replay`, payload, sameDevice)).resolves.toEqual(expected)
    await expect(call(method, payload, sameDevice)).resolves.toEqual(expected)
    expect(runtime[effect]).toHaveBeenCalledTimes(1)
    expect(reopened[effect]).not.toHaveBeenCalled()
    expect(reopened.showRepo).not.toHaveBeenCalled()
  })

  it('refuses the same action id under another owner or changed workspace scope', async () => {
    const runtime = runtimeStub()
    const context = rpcContext(runtime, owner)
    const operationId = createStructuredAgentSessionOperationId(randomUUID)
    const payload = { ...params, operationId }
    await call(method, payload, context)

    const other = rpcContext(runtime, {
      ...owner,
      pairedDeviceId: 'owner-b',
      caller: { kind: 'paired-device', deviceId: 'owner-b' }
    })
    const moved =
      method === 'worktree.create'
        ? [
            { repo: 'id:repo-b' },
            { repoHostId: 'ssh:source-b' },
            { parentWorktree: 'id:repo-a::/parent/b' }
          ]
        : [
            { projectGroupId: 'group-b' },
            { connectionId: 'source-b' },
            { folderPath: '/project/folder-b' }
          ]
    const conflict = { reason: 'workspace_create_operation_conflict' }
    for (const change of [...moved, { name: 'created-b' }]) {
      await expect(
        call(`${method}Replay`, { ...payload, ...change }, context)
      ).rejects.toMatchObject(conflict)
      await expect(call(method, { ...payload, ...change }, context)).rejects.toMatchObject(conflict)
    }
    await expect(call(`${method}Replay`, payload, other)).rejects.toMatchObject(conflict)
    await expect(call(method, payload, other)).rejects.toMatchObject(conflict)
    await expect(
      call(
        `${method}Replay`,
        payload,
        rpcContext(runtime, {
          ...owner,
          orchestrationCompatibilityEvidence: { terminalHandle: 'different-source' }
        })
      )
    ).rejects.toMatchObject(conflict)
    expect(runtime[effect]).toHaveBeenCalledTimes(1)
  })

  it('cannot turn a missing, stale or interrupted receipt into another create', async () => {
    const runtime = runtimeStub()
    const context = rpcContext(runtime, owner)
    const fresh = { ...params, operationId: createStructuredAgentSessionOperationId(randomUUID) }
    const stale = {
      ...params,
      operationId: createStructuredAgentSessionOperationId(
        randomUUID,
        Date.now() - AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS - 1_000
      )
    }
    const unavailable = { reason: 'workspace_create_receipt_unavailable' }
    await expect(call(`${method}Replay`, fresh, context)).rejects.toMatchObject(unavailable)
    await expect(call(method, stale, context)).rejects.toMatchObject(unavailable)
    await expect(call(`${method}Replay`, stale, context)).rejects.toMatchObject(unavailable)
    expect(store.listOperationRows()).toEqual([])
    expect(runtime[effect]).not.toHaveBeenCalled()

    const entered = Promise.withResolvers<void>()
    const interrupted = Promise.withResolvers<void>()
    runtime[effect].mockImplementationOnce(async () => {
      entered.resolve()
      await interrupted.promise
      throw new Error('interrupted after a possible effect')
    })
    const first = call(method, fresh, context)
    await Promise.race([entered.promise, first])
    const replay = call(`${method}Replay`, fresh, context)
    interrupted.resolve()
    await expect(first).rejects.toThrow('interrupted after a possible effect')
    await expect(replay).rejects.toMatchObject(unavailable)
    closeTestJournalHostDatabase(stateDirectory)
    store = await openTestAgentSessionRecordStore(stateDirectory)
    setAgentLaunchRecordStore(store)
    await expect(call(`${method}Replay`, fresh, context)).rejects.toMatchObject(unavailable)
    await expect(call(method, fresh, context)).rejects.toMatchObject(unavailable)
    expect(runtime[effect]).toHaveBeenCalledTimes(1)
  })

  it('lets old requests create normally without making up a replay receipt', async () => {
    const runtime = runtimeStub()
    const context = rpcContext(runtime, owner)
    await call(method, params, context)
    await expect(call(`${method}Replay`, params, context)).rejects.toMatchObject({
      reason: 'workspace_create_operation_required'
    })
    expect(runtime.openAgentSessionRecordStore).not.toHaveBeenCalled()
    expect(runtime[effect]).toHaveBeenCalledTimes(1)
  })
})

it.each(cases)(
  'can read only its own admitted $method receipt through mobile scope',
  async ({ method, params, effect }) => {
    const runtime = { ...runtimeStub(), getRuntimeId: () => 'workspace-create-receipt-test' }
    const dispatcher = new RpcDispatcher({
      runtime: rpcContext(runtime, owner).runtime,
      methods: [...WORKTREE_METHODS, ...FOLDER_WORKSPACE_METHODS],
      callerScope: { kind: 'mobile', delegated: true }
    })
    const payload = { ...params, operationId: createStructuredAgentSessionOperationId(randomUUID) }
    const request = { id: 'create', authToken: 'fixture', method, params: payload }
    const phone = {
      pairedDeviceId: 'phone-a',
      pairedDeviceParentId: 'desktop-a',
      clientKind: 'mobile'
    } as const
    const missing = await dispatcher.dispatch({ ...request, method: `${method}Replay` }, phone)
    expect(missing).toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(runtime[effect]).not.toHaveBeenCalled()
    const created = await dispatcher.dispatch(request, phone)
    expect(created).toMatchObject({ ok: true })
    const replay = { ...request, method: `${method}Replay` }
    await expect(dispatcher.dispatch(replay, phone)).resolves.toEqual(created)
    await expect(
      dispatcher.dispatch(replay, { ...phone, pairedDeviceId: 'phone-b' })
    ).resolves.toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(runtime[effect]).toHaveBeenCalledTimes(1)
  }
)

it('refuses an action id already admitted for the other workspace family', async () => {
  const runtime = runtimeStub()
  const context = rpcContext(runtime, owner)
  const operationId = createStructuredAgentSessionOperationId(randomUUID)
  await call('worktree.create', { ...git, operationId }, context)
  await expect(
    call('folderWorkspace.create', { ...folder, operationId }, context)
  ).rejects.toMatchObject({
    reason: 'workspace_create_operation_conflict'
  })
  expect(runtime.createFolderWorkspace).not.toHaveBeenCalled()
})
