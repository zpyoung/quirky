import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  WORKSTREAM_RPC_METHODS,
  workstreamClosePreviewResult,
  workstreamCreateResult,
  workstreamDecisionListResult,
  workstreamGetResult,
  workstreamRuleAddResult,
  workstreamSetLiaisonEnabledResult,
  workstreamSummaryMarkSeenResult,
  workstreamSummarySetResult,
  workstreamTodoAddResult
} from '../../../../../shared/fork-workstreams/workstream-rpc-contract'
import { classifyMethod } from '../../../../../shared/public-rpc/method-classification'
import { isQuirkySessionId } from '../../../../../shared/quirky-session-address'
import type {
  Decision,
  StandingRule
} from '../../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import {
  WorkstreamDecisions,
  setWorkstreamDecisions
} from '../../../../fork-workstreams/workstream-decisions'
import {
  setWorkstreamEscalationHandler,
  type WorkstreamEscalationHandler
} from '../../../../fork-workstreams/workstream-escalation-port'
import {
  WorkstreamService,
  type WorkstreamPorts
} from '../../../../fork-workstreams/workstream-service'
import { WorkstreamStore } from '../../../../fork-workstreams/workstream-store'
import { FakeAskRegistry } from '../../../../fork-workstreams/workstream-decision-test-harness'
import { publishHostDescriptor } from '../../../host-descriptor'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { getDestructivePreviewer } from '../../destructive-previewers'
import { RpcDispatcher } from '../../dispatcher'
import { mapRuntimeError } from '../../errors'
import { DESKTOP_RPC_CALLER } from '../../rpc-caller-identity'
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

const DECISION: Decision = {
  id: 'dec_1',
  number: 1,
  question: 'Use the v2 API?',
  options: [],
  presented: null,
  refs: { todoIds: [], workerSessionIds: [] },
  floor: null,
  source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
  state: 'awaiting-liaison',
  askId: null,
  batchId: null,
  sentAt: null,
  settlement: null,
  history: [],
  retired: false,
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedAt: '2026-12-03T00:00:00.000Z'
}

const RULE: StandingRule = {
  id: 'rule_1',
  text: 'Prefer the existing endpoint',
  createdBy: 'user',
  fromDecisionId: null,
  createdAt: '2026-12-03T00:00:00.000Z',
  removedAt: null
}

type LedgerCall = { method: string; params: unknown; caller: string | null }

/** A ledger that records what the RPC layer hands it, so these tests cover dispatch and caller checks only. */
function recordingLedger(): { calls: LedgerCall[]; ledger: WorkstreamDecisions } {
  const calls: LedgerCall[] = []
  const ledger: WorkstreamDecisions = Object.create(WorkstreamDecisions.prototype)
  const record = (method: string, params: unknown, caller: { agentSessionId: string | null }) =>
    calls.push({ method, params, caller: caller.agentSessionId })
  ledger.request = (params, caller) => {
    record('request', params, caller)
    return Promise.resolve({ decision: DECISION })
  }
  ledger.settle = (params, caller) => {
    record('settle', params, caller)
    return Promise.resolve({ decision: DECISION })
  }
  ledger.pass = (params, caller) => {
    record('pass', params, caller)
    return Promise.resolve({ decision: DECISION })
  }
  ledger.answer = (params, caller) => {
    record('answer', params, caller)
    return Promise.resolve({ decision: DECISION })
  }
  ledger.reopen = (params, caller) => {
    record('reopen', params, caller)
    return Promise.resolve({ decision: DECISION })
  }
  ledger.list = (params, caller) => {
    record('list', params, caller)
    return { decisions: [DECISION], rules: [RULE] }
  }
  ledger.addRule = (params, caller) => {
    record('addRule', params, caller)
    return Promise.resolve({ rule: RULE })
  }
  ledger.removeRule = (params, caller) => {
    record('removeRule', params, caller)
    return Promise.resolve()
  }
  return { calls, ledger }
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
  let hostPorts: WorkstreamPorts
  let userTodos: string[]

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-rpc-'))
    workerSessions = new Map()
    userTodos = []
    runtime = new QuirkyRuntimeService()
    hostPorts = ports(root, workerSessions)
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: hostPorts,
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

  it.each([
    { phone: 'direct', parent: undefined },
    { phone: 'delegated', parent: 'fixture-parent' }
  ])(
    'admits only the owning $phone phone settings writes without starting a worker',
    async ({ parent }) => {
      const created = await createWorkstream({ runtime })
      const { id } = created
      await service.registerOwnedMember(id, {
        hostId: 'local',
        workspaceKey: WORKER_KEY,
        branch: null
      })
      const decisions = new WorkstreamDecisions({
        workstreams: {
          get: (key) => service.get(key),
          resolveId: (key, caller) => service.resolveId(key, caller),
          mutate: (key, change) => service.mutate(key, change),
          activeIds: async () => [id]
        },
        registry: new FakeAskRegistry(),
        signal: () => undefined,
        notify: () => undefined,
        dismissNotice: () => undefined,
        canMove: () => false,
        paneKeyFor: () => null,
        roleOf: (key, caller) => service.roleFor(key, caller),
        now: () => Date.parse('2026-12-11T00:00:00.000Z'),
        setTimer: () => () => undefined
      })
      const runtimeId = runtime.getRuntimeId()
      const sourceId = '11111111-1111-4111-8111-111111111111'
      const owner = { sourceId, runtimeId }
      const dispatcher = new RpcDispatcher({ runtime })
      const phone = {
        clientKind: 'mobile',
        pairedDeviceId: 'fixture-phone',
        pairedDeviceParentId: parent,
        callerScope: { kind: 'mobile', delegated: parent !== undefined }
      } as const
      const pairedRuntime = {
        clientKind: 'runtime',
        pairedDeviceId: 'fixture-desktop',
        callerScope: { kind: 'runtime-paired', grants: [] }
      } as const
      const send = async (
        method: string,
        params: unknown,
        expectedRuntimeSource = owner,
        transport: Parameters<RpcDispatcher['dispatchStreaming']>[2] = phone
      ): Promise<unknown> => {
        let response = ''
        await dispatcher.dispatchStreaming(
          { id: method, authToken: 'fixture', method, params, expectedRuntimeSource },
          (data) => {
            response = data
          },
          transport
        )
        return JSON.parse(response)
      }
      const startPolicy = { id, autoApproveWorkerStarts: true }
      const liaison = { id, enabled: false }
      const newRule = { id, text: 'Use the existing endpoint' }
      const requests = [
        ['workstream.updateSettings', startPolicy],
        ['workstream.setLiaisonEnabled', liaison],
        ['workstream.ruleAdd', newRule],
        ['workstream.ruleRemove', { id, ruleId: 'not-present' }]
      ] as const
      setWorkstreamDecisions(decisions)
      publishHostDescriptor(runtimeId, { installationId: sourceId })
      try {
        const before = service.get(id).workstream
        for (const [method, params] of requests) {
          await expect(
            send(method, params, { ...owner, runtimeId: 'previous-runtime' })
          ).resolves.toMatchObject({ ok: false, error: { code: 'runtime_source_mismatch' } })
          await expect(
            send(method, params, { ...owner, sourceId: 'other-installation' })
          ).resolves.toMatchObject({ ok: false, error: { code: 'runtime_source_mismatch' } })
          await expect(send(method, params, owner, pairedRuntime)).resolves.toMatchObject({
            ok: false,
            error: { data: { reason: 'caller_not_allowed' } }
          })
        }
        expect(service.get(id).workstream).toEqual(before)

        await expect(send('workstream.setLiaisonEnabled', liaison)).resolves.toMatchObject({
          ok: true,
          result: { workstream: { id, settings: { liaisonEnabled: false } } }
        })
        const added = await send('workstream.ruleAdd', newRule)
        const { rule } = workstreamRuleAddResult.parse(
          // The dispatch reply is still an untrusted serialized envelope.
          z.object({ result: z.unknown() }).parse(added).result
        )
        expect(rule).toMatchObject({ text: newRule.text, createdBy: 'user', removedAt: null })
        expect(service.get(id).workstream.rules).toContainEqual(rule)
        await expect(send('workstream.ruleRemove', { id, ruleId: rule.id })).resolves.toMatchObject(
          {
            ok: true
          }
        )
        expect(service.get(id).workstream.rules?.[0]?.removedAt).not.toBeNull()

        const workerHooks = service.workerHooks()
        const sameRepo = { hostId: 'local', worktreeId: 'repo::/w/next' }
        expect(workerHooks.approvesWorkerStartWithoutAsking(id, sameRepo)).toBe(false)
        await expect(send('workstream.updateSettings', startPolicy)).resolves.toMatchObject({
          ok: true,
          result: { workstream: { id, settings: { autoApproveWorkerStarts: true } } }
        })
        expect(workerHooks.approvesWorkerStartWithoutAsking(id, sameRepo)).toBe(true)
        expect(
          workerHooks.approvesWorkerStartWithoutAsking(id, { ...sameRepo, hostId: 'ssh:other' })
        ).toBe(false)
        expect(
          workerHooks.approvesWorkerStartWithoutAsking(id, {
            ...sameRepo,
            worktreeId: 'other::/w/next'
          })
        ).toBe(false)
        await expect(send('orchestration.workerStart', {})).resolves.toMatchObject({
          ok: false,
          error: { code: 'forbidden' }
        })
        await expect(
          send('workstream.updateSettings', { id, autoApproveWorkerStarts: false })
        ).resolves.toMatchObject({
          ok: true,
          result: { workstream: { id, settings: { autoApproveWorkerStarts: false } } }
        })
        expect(workerHooks.approvesWorkerStartWithoutAsking(id, sameRepo)).toBe(false)
      } finally {
        publishHostDescriptor(runtimeId, null)
        setWorkstreamDecisions(null)
      }
    }
  )

  it.each([
    { client: 'direct', delegated: false },
    { client: 'delegated', delegated: true }
  ])(
    'refuses legacy and reviewed close methods for a $client phone at host dispatch',
    async ({ delegated }) => {
      const { id } = await createWorkstream({ runtime })
      const preview = vi
        .spyOn(service, 'closePreview')
        .mockRejectedValue(new Error('Unexpected preview'))
      const commit = vi
        .spyOn(service, 'closeCommit')
        .mockRejectedValue(new Error('Unexpected close'))
      const dispatcher = new RpcDispatcher({ runtime })
      const reviewedPreview = vi.spyOn(service, 'closeReviewPreview')
      const reviewedCommit = vi.spyOn(service, 'closeReviewed')
      const requests = [
        { method: 'workstream.closePreview', params: { id } },
        { method: 'workstream.closePreview', params: { id, reviewVersion: 1 } },
        { method: 'workstream.closeCommit', params: { id, removeWorkspaceKeys: [] } },
        { method: 'workstream.closeReviewed', params: { id, removeWorkspaceKeys: [] } }
      ]
      for (const { method, params } of requests) {
        const reply = vi.fn<(response: string) => void>()
        await dispatcher.dispatchStreaming(
          { id: method, authToken: 'fixture', method, params },
          reply,
          {
            clientKind: 'mobile',
            pairedDeviceId: 'fixture-phone',
            callerScope: { kind: 'mobile', delegated }
          }
        )

        expect(reply).toHaveBeenCalledOnce()
        expect(JSON.parse(reply.mock.calls[0]?.[0] ?? 'null')).toMatchObject({
          id: method,
          ok: false,
          error: {
            code: 'forbidden',
            message: `Method '${method}' is not available to mobile clients`
          }
        })
      }
      expect(preview).not.toHaveBeenCalled()
      expect(commit).not.toHaveBeenCalled()
      expect(reviewedPreview).not.toHaveBeenCalled()
      expect(reviewedCommit).not.toHaveBeenCalled()
    }
  )

  it('executes only the selected, current owner review once, against inert ports', async () => {
    const { id } = await createWorkstream({ runtime })
    const { id: otherId } = await createWorkstream({ runtime })
    const keep = 'worktree:repo::/w/keep'
    const attached = 'folder:docs'
    for (const workspaceKey of [WORKER_KEY, keep] as const) {
      await service.registerOwnedMember(id, { hostId: 'local', workspaceKey, branch: null })
    }
    await service.attachMember(id, { hostId: 'local', workspaceKey: attached })
    let evidence = 'private-checkout-snapshot'
    hostPorts.readMemberEvidence = async (member) => ({
      exists: true,
      dirtyFileCount: 1,
      unpushedCommitCount: 0,
      review: 'open',
      reviewSnapshot: member.workspaceKey === WORKER_KEY ? evidence : member.workspaceKey,
      canRemoveReviewed: true
    })
    // Registration captures the reader once. Keep it stable while injecting the mutable fixture.
    const fixtureService = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: hostPorts
    })
    bindWorkstreamService(runtime, fixtureService)
    const releaseWorkers = vi.fn(async () => 0)
    hostPorts.releaseWorkers = releaseWorkers
    const remove = vi
      .spyOn(hostPorts, 'removeMember')
      .mockRejectedValue(new Error('inert execution boundary'))
    const desktop = { caller: DESKTOP_RPC_CALLER, clientKind: 'runtime' } as const
    const paired = { pairedDeviceId: 'foreign-device', clientKind: 'runtime' } as const
    const dispatcher = new RpcDispatcher({ runtime })
    const send = (method: string, params: unknown) =>
      dispatcher.dispatch({ id: 'reviewed-close', authToken: 'fixture', method, params }, desktop)
    const preview = async () => {
      const reply = await send('workstream.closePreview', { id, reviewVersion: 1 })
      if (!reply.ok) {
        throw new Error(reply.error.message)
      }
      const parsed = workstreamClosePreviewResult.parse(reply.result)
      expect(parsed.members).toHaveLength(3)
      expect(parsed.review?.removableWorkspaceKeys).toEqual([WORKER_KEY, keep])
      expect(JSON.stringify(reply.result)).not.toMatch(
        /private-checkout-snapshot|canRemoveReviewed/
      )
      if (!parsed.review) {
        throw new Error('Missing owner review')
      }
      const { runtimeId, token } = parsed.review
      return { id, removeWorkspaceKeys: [WORKER_KEY], review: { runtimeId, token } }
    }
    const close = (params: unknown) => send('workstream.closeReviewed', params)
    const refusal = (reason: string) => ({ ok: false, error: { data: { reason } } })

    await expect(send('workstream.closePreview', { id })).resolves.toMatchObject({
      ok: true,
      result: { members: expect.any(Array) }
    })
    await expect(
      send('workstream.closeCommit', { id, removeWorkspaceKeys: [] })
    ).resolves.toMatchObject(refusal('close_review_required'))
    await expect(
      dispatcher.dispatch(
        {
          id: 'old-paired-desktop',
          authToken: 'fixture',
          method: 'workstream.closeCommit',
          params: { id, removeWorkspaceKeys: [] }
        },
        paired
      )
    ).resolves.toMatchObject(refusal('close_review_required'))
    await expect(close({ id, removeWorkspaceKeys: [] })).resolves.toMatchObject(
      refusal('close_review_required')
    )
    const reviewed = await preview()
    await expect(
      dispatcher.dispatch(
        {
          id: 'foreign-caller',
          authToken: 'fixture',
          method: 'workstream.closeReviewed',
          params: reviewed
        },
        paired
      )
    ).resolves.toMatchObject(refusal('close_review_invalid'))
    await expect(close({ ...reviewed, id: otherId })).resolves.toMatchObject(
      refusal('close_review_invalid')
    )
    const replacement = new QuirkyRuntimeService()
    bindWorkstreamService(replacement, fixtureService)
    const replacementDispatcher = new RpcDispatcher({ runtime: replacement })
    await expect(
      replacementDispatcher.dispatch(
        {
          id: 'replaced-runtime',
          authToken: 'fixture',
          method: 'workstream.closeReviewed',
          params: reviewed
        },
        desktop
      )
    ).resolves.toMatchObject(refusal('close_review_runtime_changed'))

    const next = await preview()
    await expect(close(reviewed)).resolves.toMatchObject(refusal('close_review_invalid'))
    await expect(close({ ...next, removeWorkspaceKeys: [attached] })).resolves.toMatchObject(
      refusal('close_review_invalid_actions')
    )
    await expect(
      close({ ...(await preview()), removeWorkspaceKeys: [WORKER_KEY, WORKER_KEY] })
    ).resolves.toMatchObject(refusal('close_review_invalid_actions'))
    await expect(
      close({ ...(await preview()), removeWorkspaceKeys: ['worktree:unknown'] })
    ).resolves.toMatchObject(refusal('close_review_invalid_actions'))
    const changedRecord = await preview()
    await fixtureService.updateSettings(id, { workerCap: 2 })
    await expect(close(changedRecord)).resolves.toMatchObject(refusal('close_review_stale'))
    const changedMember = await preview()
    evidence = 'replacement-checkout-snapshot'
    await expect(close(changedMember)).resolves.toMatchObject(refusal('close_review_stale'))
    expect(releaseWorkers).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()

    const beforeStop = await preview()
    releaseWorkers.mockImplementationOnce(async () => {
      evidence = 'changed-during-worker-stop'
      return 0
    })
    await expect(close(beforeStop)).resolves.toMatchObject(refusal('close_review_stale'))
    expect(remove).not.toHaveBeenCalled()
    releaseWorkers.mockClear()

    const current = await preview()
    await expect(close(current)).resolves.toMatchObject({ ok: false })
    expect(releaseWorkers).toHaveBeenCalledExactlyOnceWith('run_1', [WORKER_KEY])
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspaceKey: WORKER_KEY }),
      true
    )
    await expect(close(current)).resolves.toMatchObject(refusal('close_review_invalid'))
    expect(remove).toHaveBeenCalledTimes(1)
    expect(fixtureService.get(id).workstream.archivedAt).toBeNull()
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

  describe('the liaison methods', () => {
    afterEach(() => {
      setWorkstreamDecisions(null)
      vi.restoreAllMocks()
    })

    async function createWithLiaison(): Promise<{
      created: Workstream
      orchestrator: RpcContext
      liaison: RpcContext
      user: RpcContext
      terminalAgent: RpcContext
    }> {
      const created = await createWorkstream({ runtime })
      const liaisonSession = created.liaison?.agentSessionId ?? ''
      expect(liaisonSession).not.toBe('')
      return {
        created,
        orchestrator: {
          runtime,
          orchestrationCaller: orchestratorCaller(created.orchestrator.agentSessionId ?? '')
        },
        liaison: { runtime, orchestrationCaller: orchestratorCaller(liaisonSession) },
        user: { runtime, caller: { kind: 'desktop' } },
        terminalAgent: { runtime, caller: { kind: 'local-cli' } }
      }
    }

    it('hands each decision and rule call to the ledger with the resolved workstream and the verified caller', async () => {
      const { calls, ledger } = recordingLedger()
      setWorkstreamDecisions(ledger)
      const { created, orchestrator, liaison, user } = await createWithLiaison()
      const orchestratorSession = created.orchestrator.agentSessionId
      const liaisonSession = created.liaison?.agentSessionId

      await call(
        'workstream.decisionRequest',
        { question: 'Use v2?', options: [], floor: 'scope-change' },
        orchestrator
      )
      await call(
        'workstream.decisionSettle',
        { decisionId: 'dec_1', optionId: 'yes', precedentId: 'dec_0' },
        liaison
      )
      await call('workstream.decisionPass', { decisionId: 'dec_1', question: 'Reworded?' }, liaison)
      await call('workstream.ruleAdd', { text: 'Prefer v1' }, liaison)
      await call('workstream.ruleRemove', { ruleId: 'rule_1' }, liaison)
      await call('workstream.decisionList', { state: 'settled' }, liaison)
      await call(
        'workstream.decisionAnswer',
        { id: created.id, decisionId: 'dec_1', optionId: 'yes' },
        user
      )
      await call(
        'workstream.decisionReopen',
        { id: created.id, decisionId: 'dec_1', text: 'Actually no' },
        user
      )
      await call('workstream.ruleAdd', { id: created.id, text: 'From the user' }, user)

      expect(calls).toEqual([
        {
          method: 'request',
          params: { id: created.id, question: 'Use v2?', options: [], floor: 'scope-change' },
          caller: orchestratorSession
        },
        {
          method: 'settle',
          params: { id: created.id, decisionId: 'dec_1', optionId: 'yes', precedentId: 'dec_0' },
          caller: liaisonSession
        },
        {
          method: 'pass',
          params: { id: created.id, decisionId: 'dec_1', question: 'Reworded?' },
          caller: liaisonSession
        },
        {
          method: 'addRule',
          params: { id: created.id, text: 'Prefer v1' },
          caller: liaisonSession
        },
        {
          method: 'removeRule',
          params: { id: created.id, ruleId: 'rule_1' },
          caller: liaisonSession
        },
        { method: 'list', params: { state: 'settled' }, caller: liaisonSession },
        {
          method: 'answer',
          params: { id: created.id, decisionId: 'dec_1', optionId: 'yes' },
          caller: null
        },
        {
          method: 'reopen',
          params: { id: created.id, decisionId: 'dec_1', text: 'Actually no' },
          caller: null
        },
        {
          method: 'addRule',
          params: { id: created.id, text: 'From the user' },
          caller: null
        }
      ])
    })

    it('returns the ledger results in the contract shape', async () => {
      setWorkstreamDecisions(recordingLedger().ledger)
      const { liaison } = await createWithLiaison()

      const listed = workstreamDecisionListResult.parse(
        await call('workstream.decisionList', {}, liaison)
      )

      expect(listed.decisions.map((decision) => decision.id)).toEqual(['dec_1'])
      expect(listed.rules.map((rule) => rule.id)).toEqual(['rule_1'])
    })

    it('refuses a decision answer or reopen from the orchestrator and from the liaison, and takes it from the user', async () => {
      const { calls, ledger } = recordingLedger()
      setWorkstreamDecisions(ledger)
      const { created, orchestrator, liaison, user, terminalAgent } = await createWithLiaison()
      const params = { id: created.id, decisionId: 'dec_1', optionId: 'yes' }

      for (const method of ['workstream.decisionAnswer', 'workstream.decisionReopen']) {
        for (const agent of [orchestrator, liaison, terminalAgent, { runtime }]) {
          await expect(call(method, params, agent), method).rejects.toMatchObject({
            code: 'unauthorized',
            reason: 'agent_cannot_answer_decision'
          })
        }
        await expect(call(method, params, user), method).resolves.toBeDefined()
      }

      expect(calls.map((entry) => entry.method)).toEqual(['answer', 'reopen'])
    })

    it('takes a decision answer from a paired phone and refuses one from a paired CLI', async () => {
      const { calls, ledger } = recordingLedger()
      setWorkstreamDecisions(ledger)
      const { created } = await createWithLiaison()
      const params = { id: created.id, decisionId: 'dec_1', optionId: 'yes' }
      const device = { kind: 'paired-device', deviceId: 'device_1' } as const

      await expect(
        call('workstream.decisionAnswer', params, { runtime, caller: device, clientKind: 'mobile' })
      ).resolves.toBeDefined()
      await expect(
        call('workstream.decisionAnswer', params, {
          runtime,
          caller: device,
          clientKind: 'runtime'
        })
      ).rejects.toMatchObject({ code: 'unauthorized', reason: 'agent_cannot_answer_decision' })

      expect(calls.map((entry) => entry.method)).toEqual(['answer'])
    })

    it('leaves a user-side rule change to the user and the liaison, refusing a terminal agent and the orchestrator', async () => {
      const { calls, ledger } = recordingLedger()
      setWorkstreamDecisions(ledger)
      const { created, orchestrator, liaison, user, terminalAgent } = await createWithLiaison()
      const refused = { code: 'unauthorized', reason: 'caller_not_allowed' }

      for (const agent of [orchestrator, terminalAgent, { runtime }]) {
        await expect(
          call('workstream.ruleAdd', { id: created.id, text: 'x' }, agent)
        ).rejects.toMatchObject(refused)
        await expect(
          call('workstream.ruleRemove', { id: created.id, ruleId: 'rule_1' }, agent)
        ).rejects.toMatchObject(refused)
      }
      expect(calls).toEqual([])

      await call('workstream.ruleAdd', { id: created.id, text: 'x' }, liaison)
      await call('workstream.ruleRemove', { id: created.id, ruleId: 'rule_1' }, liaison)
      await call('workstream.ruleAdd', { id: created.id, text: 'x' }, user)
      await call('workstream.ruleRemove', { id: created.id, ruleId: 'rule_1' }, user)

      expect(calls.map((entry) => entry.method)).toEqual([
        'addRule',
        'removeRule',
        'addRule',
        'removeRule'
      ])
    })

    it('refuses an orchestrator or liaison that names another workstream in a liaison mutation', async () => {
      const { calls, ledger } = recordingLedger()
      setWorkstreamDecisions(ledger)
      const { orchestrator, liaison } = await createWithLiaison()
      const other = await createWorkstream({ runtime })
      const mutations: [string, Record<string, unknown>][] = [
        ['workstream.decisionRequest', { question: 'x', options: [] }],
        ['workstream.decisionSettle', { decisionId: 'dec_1', precedentId: 'dec_0' }],
        ['workstream.decisionPass', { decisionId: 'dec_1' }],
        ['workstream.report', { text: 'x' }],
        ['workstream.directive', { text: 'x' }],
        ['workstream.summarySet', { whereThingsStand: 'x', next: 'y', reason: 'report' }],
        ['workstream.ruleAdd', { text: 'x' }],
        ['workstream.ruleRemove', { ruleId: 'rule_1' }]
      ]

      for (const agent of [orchestrator, liaison]) {
        for (const [name, params] of mutations) {
          await expect(call(name, { id: other.id, ...params }, agent), name).rejects.toMatchObject({
            code: 'unauthorized',
            reason: 'other_workstream'
          })
        }
      }

      expect(calls).toEqual([])
    })

    it('sends a report from the orchestrator and a directive from the liaison through the service', async () => {
      const { created, orchestrator, liaison } = await createWithLiaison()
      const report = vi.spyOn(service, 'report').mockResolvedValue()
      const directive = vi.spyOn(service, 'directive').mockResolvedValue()

      await call('workstream.report', { text: 'API merged', milestone: true }, orchestrator)
      await call('workstream.directive', { text: 'Hold the release' }, liaison)

      expect(report).toHaveBeenCalledWith(
        created.id,
        { text: 'API merged', milestone: true },
        { agentSessionId: created.orchestrator.agentSessionId }
      )
      expect(directive).toHaveBeenCalledWith(
        created.id,
        { text: 'Hold the release' },
        { agentSessionId: created.liaison?.agentSessionId }
      )
    })

    it('refuses a report from anyone but the orchestrator and a directive from anyone but the liaison', async () => {
      const { created, orchestrator, liaison, user } = await createWithLiaison()
      const refused = { code: 'unauthorized', reason: 'caller_not_allowed' }

      await expect(
        call('workstream.report', { id: created.id, text: 'x' }, liaison)
      ).rejects.toMatchObject(refused)
      await expect(
        call('workstream.report', { id: created.id, text: 'x' }, user)
      ).rejects.toMatchObject(refused)
      await expect(
        call('workstream.directive', { id: created.id, text: 'x' }, orchestrator)
      ).rejects.toMatchObject(refused)
      await expect(
        call('workstream.directive', { id: created.id, text: 'x' }, user)
      ).rejects.toMatchObject(refused)
    })

    it('lets only the user turn the liaison on or off, and returns the projected record', async () => {
      const { created, orchestrator, liaison, user, terminalAgent } = await createWithLiaison()
      const refused = { code: 'unauthorized', reason: 'caller_not_allowed' }
      const enable = vi.spyOn(service, 'setLiaisonEnabled').mockResolvedValue(created)

      for (const agent of [orchestrator, liaison, terminalAgent, { runtime }]) {
        await expect(
          call('workstream.setLiaisonEnabled', { id: created.id, enabled: false }, agent)
        ).rejects.toMatchObject(refused)
      }
      expect(enable).not.toHaveBeenCalled()
      const result = workstreamSetLiaisonEnabledResult.parse(
        await call('workstream.setLiaisonEnabled', { id: created.id, enabled: false }, user)
      )

      expect(enable).toHaveBeenCalledWith(created.id, false, { agentSessionId: null })
      expect(result.workstream.id).toBe(created.id)
    })

    it('takes a summary write from the liaison only, and returns the projected record', async () => {
      const { created, orchestrator, liaison, user, terminalAgent } = await createWithLiaison()
      const params = {
        id: created.id,
        whereThingsStand: 'API in review',
        next: 'Merge the API PR',
        reason: 'report'
      }

      for (const agent of [orchestrator, user, terminalAgent, { runtime }]) {
        await expect(call('workstream.summarySet', params, agent)).rejects.toMatchObject({
          code: 'unauthorized',
          reason: 'caller_not_allowed'
        })
      }
      expect(service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])

      const first = workstreamSummarySetResult.parse(
        await call('workstream.summarySet', { ...params, id: undefined }, liaison)
      )
      const again = workstreamSummarySetResult.parse(
        await call('workstream.summarySet', params, liaison)
      )

      expect(first.stored).toBe(true)
      expect(first.workstream.liaisonSummaries?.[0]).toMatchObject({
        version: 1,
        reason: 'first-report'
      })
      expect(again.stored).toBe(false)
    })

    it('answers an invalid summary with the stable invalid_argument code', async () => {
      const { created, liaison } = await createWithLiaison()

      await expect(
        call(
          'workstream.summarySet',
          { id: created.id, whereThingsStand: '', next: 'Next', reason: 'asked' },
          liaison
        )
      ).rejects.toMatchObject({ code: 'invalid_argument', reason: 'summary_invalid' })
    })

    it('lets the user and a paired phone mark the summary seen, and refuses every agent and a paired CLI', async () => {
      const { created, orchestrator, liaison, user, terminalAgent } = await createWithLiaison()
      await service.summarySet(
        created.id,
        { whereThingsStand: 'API in review', next: 'Merge', reason: 'report' },
        { agentSessionId: created.liaison?.agentSessionId ?? null }
      )
      const params = { id: created.id, version: 1 }
      const device = { kind: 'paired-device', deviceId: 'device_1' } as const
      const refused = { code: 'unauthorized', reason: 'caller_not_allowed' }

      for (const agent of [
        orchestrator,
        liaison,
        terminalAgent,
        { runtime },
        { runtime, caller: device, clientKind: 'runtime' as const }
      ]) {
        await expect(call('workstream.summaryMarkSeen', params, agent)).rejects.toMatchObject(
          refused
        )
      }
      expect(service.get(created.id).workstream.liaisonSummarySeenVersion ?? 0).toBe(0)

      const fromPhone = workstreamSummaryMarkSeenResult.parse(
        await call('workstream.summaryMarkSeen', params, {
          runtime,
          caller: device,
          clientKind: 'mobile'
        })
      )
      expect(fromPhone.workstream.liaisonSummarySeenVersion).toBe(1)
      await expect(call('workstream.summaryMarkSeen', params, user)).resolves.toBeDefined()
    })

    it('refuses a membership change from the liaison, and takes the same change from the user', async () => {
      const { created, liaison, user } = await createWithLiaison()
      const params = { id: created.id, hostId: 'local', workspaceKey: 'folder:docs' }

      await expect(call('workstream.attachMember', params, liaison)).rejects.toMatchObject({
        code: 'unauthorized',
        reason: 'liaison_cannot_attach'
      })
      expect(service.get(created.id).workstream.members).toEqual([])

      await call('workstream.attachMember', params, user)
      await expect(call('workstream.detachMember', params, liaison)).rejects.toMatchObject({
        code: 'unauthorized',
        reason: 'liaison_cannot_detach'
      })
      expect(service.get(created.id).workstream.members).toHaveLength(1)

      await call('workstream.detachMember', params, user)
      expect(service.get(created.id).workstream.members).toEqual([])
    })

    it('answers liaison_not_enabled when no ledger is installed', async () => {
      const { liaison } = await createWithLiaison()

      await expect(call('workstream.decisionList', {}, liaison)).rejects.toMatchObject({
        reason: 'liaison_not_enabled'
      })
    })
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
