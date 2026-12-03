import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  WORKSTREAM_RPC_METHODS,
  workstreamCreateResult,
  workstreamGetResult,
  workstreamTodoAddResult
} from '../../../../../shared/fork-workstreams/workstream-rpc-contract'
import { classifyMethod } from '../../../../../shared/public-rpc/method-classification'
import { isQuirkySessionId } from '../../../../../shared/quirky-session-address'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import {
  setWorkstreamEscalationHandler,
  type WorkstreamEscalationHandler
} from '../../../../fork-workstreams/workstream-escalation-port'
import {
  WorkstreamService,
  type WorkstreamPorts
} from '../../../../fork-workstreams/workstream-service'
import { WorkstreamStore } from '../../../../fork-workstreams/workstream-store'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { getDestructivePreviewer } from '../../destructive-previewers'
import { mapRuntimeError } from '../../errors'
import '../../public-call-resolvers'
import { ALL_RPC_METHODS } from '../index'
import { WORKSTREAM_METHODS, bindWorkstreamService } from './workstreams'

const WORKER_KEY = 'worktree:repo::/w/api' as const

function ports(root: string, workerSessions: Map<string, typeof WORKER_KEY>): WorkstreamPorts {
  let minted = 0
  return {
    workspaceDir: () => join(root, 'quirky', 'workspaces'),
    branchPrefix: () => Promise.resolve('you'),
    fetchTracker: () => Promise.resolve({}),
    ensureProjectGroup: () => Promise.resolve('group-1'),
    createFolderWorkspace: () => Promise.resolve({ id: 'fw-1' }),
    removeFolderWorkspace: () => Promise.resolve(),
    mintOrchestratorSessionId: (agent) => `${agent}_session_${(minted += 1)}`,
    createRun: () => 'run_1',
    launchOrchestrator: () => Promise.resolve(),
    stopOrchestrator: () => Promise.resolve(),
    removeMember: () => Promise.resolve(),
    memberExists: () => Promise.resolve(true),
    repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
    sessionWorkspace: (sessionId) => {
      const workspaceKey = workerSessions.get(sessionId)
      return Promise.resolve(workspaceKey ? { hostId: 'local', workspaceKey } : null)
    },
    attachDestination: () => Promise.reject(new Error('not used')),
    readMemberEvidence: () =>
      Promise.resolve({
        exists: true,
        dirtyFileCount: 2,
        unpushedCommitCount: 0,
        review: 'open'
      }),
    liveWorkerCount: () => 0
  }
}

function orchestratorCaller(sessionId: string): OrchestrationSessionCaller {
  if (!isQuirkySessionId(sessionId)) {
    throw new Error(`not a session id: ${sessionId}`)
  }
  return {
    address: `quirky_session_id:${sessionId}`,
    terminalHandle: null,
    paneKey: null,
    quirkySessionId: sessionId,
    sessionId,
    workspaceId: 'fw-1'
  }
}

function findMethod(name: string) {
  const method = eraseRpcMethods(WORKSTREAM_METHODS).find((candidate) => candidate.name === name)
  if (!method?.params) {
    throw new Error(`Method not found: ${name}`)
  }
  return { handler: method.handler, params: method.params }
}

async function call(name: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const method = findMethod(name)
  return method.handler(method.params.parse(params), ctx)
}

describe('workstream RPC registration', () => {
  it('registers every method in the shared contract as a workspace method, once', () => {
    expect(WORKSTREAM_METHODS.map((method) => method.name).toSorted()).toEqual(
      [...WORKSTREAM_RPC_METHODS].toSorted()
    )
    expect(WORKSTREAM_METHODS.every((method) => method.permission === 'workspace')).toBe(true)
    const registered = new Set(ALL_RPC_METHODS.map((method) => method.name))
    for (const name of WORKSTREAM_RPC_METHODS) {
      expect(registered.has(name), name).toBe(true)
    }
  })

  it('classifies every method, with the close commit as a workspace delete', () => {
    for (const name of WORKSTREAM_RPC_METHODS) {
      expect(classifyMethod(name), name).toBeDefined()
    }
    expect(classifyMethod('workstream.closeCommit')).toMatchObject({
      kind: 'legacy-cli',
      destructive: { category: 'workspace-delete' }
    })
    expect(classifyMethod('workstream.reopen')).toMatchObject({ kind: 'legacy-cli' })
  })
})

describe('workstream RPC calls', () => {
  let root: string
  let runtime: QuirkyRuntimeService
  let service: WorkstreamService
  let workerSessions: Map<string, typeof WORKER_KEY>
  let userTodos: string[]

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-rpc-'))
    workerSessions = new Map()
    userTodos = []
    runtime = new QuirkyRuntimeService()
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: ports(root, workerSessions),
      onUserTodoChange: (id) => userTodos.push(id)
    })
    bindWorkstreamService(runtime, service)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  async function createWorkstream(ctx: RpcContext): Promise<Workstream> {
    const created = await call(
      'workstream.create',
      { name: 'Cleanup', orchestratorAgent: 'claude' },
      ctx
    )
    return workstreamCreateResult.parse(created).workstream
  }

  it('answers with the stable error contract, carrying the workstream code as the reason', async () => {
    const ctx: RpcContext = { runtime }

    const failure = await call('workstream.get', { id: 'ws_missing' }, ctx).catch(
      (error: unknown) => mapRuntimeError('req-1', { runtimeId: 'test' }, error)
    )

    expect(failure).toMatchObject({
      ok: false,
      error: { code: 'not_found', data: { reason: 'workstream_not_found' } }
    })
  })

  it('is unavailable on a runtime with no workstream service', async () => {
    await expect(
      call('workstream.list', {}, { runtime: new QuirkyRuntimeService() })
    ).rejects.toMatchObject({ code: 'unavailable', reason: 'runtime_unavailable' })
  })

  it('resolves an omitted id from the verified orchestrator session and records its todos as the orchestrator', async () => {
    const created = await createWorkstream({ runtime })
    const session = created.orchestrator.agentSessionId ?? ''
    const ctx: RpcContext = { runtime, orchestrationCaller: orchestratorCaller(session) }

    const added = await call('workstream.todoAdd', { text: 'Wire the webhook' }, ctx)

    expect(workstreamTodoAddResult.parse(added).workstream.todos).toMatchObject([
      { text: 'Wire the webhook', createdBy: 'orchestrator' }
    ])
    expect(userTodos).toEqual([])
    const shown = await call('workstream.get', {}, ctx)
    expect(workstreamGetResult.parse(shown).workstream.id).toBe(created.id)
  })

  it('sends a liaison activity kind as a milestone with the real kind alongside, and stores it unchanged', async () => {
    const created = await createWorkstream({ runtime })
    await service.appendActivity(created.id, {
      at: '2026-12-03T00:00:00.000Z',
      kind: 'decision-requested',
      summary: 'Which approach?',
      subject: 'dec_1'
    })

    const shown = workstreamGetResult.parse(
      await call('workstream.get', { id: created.id }, { runtime })
    )

    expect(shown.workstream.activity.at(-1)).toMatchObject({
      kind: 'milestone',
      liaisonKind: 'decision-requested',
      summary: 'Which approach?'
    })
    expect(service.get(created.id).workstream.activity.at(-1)?.kind).toBe('decision-requested')
  })

  it('records a todo as the user when the caller is not the orchestrator, and wakes for it', async () => {
    const created = await createWorkstream({ runtime })

    await call(
      'workstream.todoAdd',
      { id: created.id, text: 'Update the release notes' },
      { runtime }
    )

    expect(userTodos).toEqual([created.id])
    await expect(
      call('workstream.todoAdd', { text: 'no id, no session' }, { runtime })
    ).rejects.toMatchObject({
      reason: 'workstream_not_found'
    })
  })

  it('refuses an attach from the workstream orchestrator, and attaches for the user', async () => {
    const created = await createWorkstream({ runtime })
    const session = created.orchestrator.agentSessionId ?? ''
    const params = { id: created.id, hostId: 'local', workspaceKey: 'folder:docs' }

    await expect(
      call('workstream.attachMember', params, {
        runtime,
        orchestrationCaller: orchestratorCaller(session)
      })
    ).rejects.toMatchObject({ code: 'unauthorized', reason: 'orchestrator_cannot_attach' })
    expect(service.get(created.id).workstream.members).toEqual([])

    await call('workstream.attachMember', params, { runtime })

    expect(service.get(created.id).workstream.members).toMatchObject([
      { workspaceKey: 'folder:docs', ownership: 'attached', addedBy: 'user' }
    ])
  })

  it('refuses an orchestrator that names another workstream in any mutating call, and still lets it read', async () => {
    const own = await createWorkstream({ runtime })
    const other = await createWorkstream({ runtime })
    const ctx: RpcContext = {
      runtime,
      orchestrationCaller: orchestratorCaller(own.orchestrator.agentSessionId ?? '')
    }
    const member = { hostId: 'local', workspaceKey: 'folder:docs' }
    const mutations: [string, Record<string, unknown>][] = [
      ['workstream.updateSettings', { workerCap: 2 }],
      ['workstream.attachMember', member],
      ['workstream.detachMember', member],
      ['workstream.todoAdd', { text: 'x' }],
      ['workstream.todoUpdate', { todoId: 'todo_1', state: 'done' }],
      ['workstream.todoReorder', { todoIds: [] }],
      ['workstream.log', { text: 'x' }],
      ['workstream.milestone', { text: 'x' }],
      ['workstream.attachFile', { workerSessionId: 'claude_worker1', path: 'brief.md' }],
      ['workstream.closeCommit', { removeWorkspaceKeys: [] }],
      ['workstream.reopen', {}]
    ]

    for (const [name, params] of mutations) {
      await expect(call(name, { id: other.id, ...params }, ctx), name).rejects.toMatchObject({
        code: 'unauthorized',
        reason: 'other_workstream'
      })
    }
    await expect(
      call(
        'workstream.escalate',
        {
          workstreamId: other.id,
          workerSessionId: 'claude_worker1',
          question: 'Add a dependency?',
          options: [{ id: 'yes', label: 'Yes' }]
        },
        ctx
      )
    ).rejects.toMatchObject({ code: 'unauthorized', reason: 'other_workstream' })

    const untouched = service.get(other.id).workstream
    expect(untouched.archivedAt).toBeNull()
    expect(untouched.todos).toEqual([])
    expect(untouched.settings.workerCap).toBe(4)
    await expect(call('workstream.get', { id: other.id }, ctx)).resolves.toBeDefined()
    await expect(call('workstream.closePreview', { id: other.id }, ctx)).resolves.toBeDefined()
    await expect(
      call('workstream.updateSettings', { id: own.id, workerCap: 2 }, ctx)
    ).resolves.toBeDefined()
    await expect(
      call('workstream.attachMember', { id: other.id, ...member }, { runtime })
    ).resolves.toBeDefined()
  })

  it('never takes the actor from params', () => {
    expect(
      findMethod('workstream.todoAdd').params.safeParse({
        id: 'ws_1',
        text: 'x',
        by: 'orchestrator'
      }).data
    ).toEqual({
      id: 'ws_1',
      text: 'x'
    })
  })

  it('delegates an escalation to the installed handler after checking the worker is a member', async () => {
    const created = await createWorkstream({ runtime })
    const seen: { workstreamId: string | undefined; caller: string | null }[] = []
    const handler: WorkstreamEscalationHandler = {
      escalate: (params, caller) => {
        seen.push({ workstreamId: params.workstreamId, caller: caller.agentSessionId })
        return Promise.resolve({ escalationId: 'esc_1' })
      },
      answer: () => Promise.resolve()
    }
    setWorkstreamEscalationHandler(handler)
    const session = created.orchestrator.agentSessionId ?? ''
    const ctx: RpcContext = { runtime, orchestrationCaller: orchestratorCaller(session) }
    const params = {
      workerSessionId: 'claude_worker1',
      question: 'Add a dependency?',
      options: [{ id: 'yes', label: 'Yes' }]
    }

    await expect(call('workstream.escalate', params, ctx)).rejects.toMatchObject({
      reason: 'worker_not_member'
    })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WORKER_KEY,
      branch: null
    })
    workerSessions.set('claude_worker1', WORKER_KEY)

    await expect(call('workstream.escalate', params, ctx)).resolves.toEqual({
      escalationId: 'esc_1'
    })
    expect(seen).toEqual([{ workstreamId: created.id, caller: session }])
  })

  it('refuses an escalation answer from the orchestrator, and passes the user through', async () => {
    const created = await createWorkstream({ runtime })
    const answered: unknown[] = []
    setWorkstreamEscalationHandler({
      escalate: () => Promise.resolve({ escalationId: 'esc_1' }),
      answer: (params) => {
        answered.push(params)
        return Promise.resolve()
      }
    })
    const params = { escalationId: 'esc_1', optionId: 'yes' }

    await expect(
      call('workstream.escalationAnswer', params, {
        runtime,
        orchestrationCaller: orchestratorCaller(created.orchestrator.agentSessionId ?? '')
      })
    ).rejects.toMatchObject({
      code: 'unauthorized',
      reason: 'orchestrator_cannot_answer_escalation'
    })
    expect(answered).toEqual([])

    await call('workstream.escalationAnswer', params, { runtime })
    expect(answered).toHaveLength(1)
  })

  it('previews a close commit line by line before anything is removed', async () => {
    const created = await createWorkstream({ runtime })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WORKER_KEY,
      branch: null
    })
    await service.attachMember(created.id, { hostId: 'local', workspaceKey: 'folder:docs' })
    const previewer = getDestructivePreviewer('workstream.closeCommit')

    const lines = await previewer?.(
      { id: created.id, removeWorkspaceKeys: [WORKER_KEY] },
      { runtime }
    )

    expect(lines?.[0]).toContain('archives the workstream')
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`removes ${WORKER_KEY} from disk`),
        expect.stringContaining('2 modified files'),
        'detaches folder:docs and leaves it on disk'
      ])
    )
  })
})
