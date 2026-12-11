import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WORKSTREAM_RPC_METHODS,
  workstreamCreateResult,
  workstreamDecisionAnswerResult,
  workstreamDecisionListResult,
  workstreamDecisionPassResult,
  workstreamDecisionRequestResult,
  workstreamGetResult,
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
import { AvatarHold, setAvatarHold } from '../../../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../../../avatar/avatar-hold-persistence'
import { isAvatarPresent, offerToAvatar, resolveAvatarItem } from '../../../../avatar/avatar-offer'
import { setup as setupAvatar } from '../../../../avatar/avatar-runtime.test-fixture'
import { offerAsksToAvatar } from '../../../../fork-ask-question-tool/ask-avatar-offer'
import { parseDecisionRequestId } from '../../../../fork-workstreams/workstream-decision-request-ids'
import { paneKey } from '../../../../fork-workstreams/workstream-decision-test-harness'
import { escalationAskRegistry } from '../../../../fork-workstreams/workstream-escalation'
import {
  WorkstreamDecisions,
  setWorkstreamDecisions,
  type DecisionNotice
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
import { NeedsYouLedger, setNeedsYouLedger } from '../../../../needs-you/needs-you-ledger'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { RpcDispatcher } from '../../dispatcher'
import { getDestructivePreviewer } from '../../destructive-previewers'
import { mapRuntimeError } from '../../errors'
import '../../public-call-resolvers'
import { AVATAR_METHODS, bindAvatarRuntime, bindAvatarStores } from '../avatar'
import { createAskRpcHarness } from '../fork-ask-question-tool/ask-rpc-test-harness'
import { NEEDS_YOU_METHODS } from '../needs-you'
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

    it.each(['direct', 'held'] as const)(
      'keeps a %s workstream decision visible after its real Ask ends',
      async (state) => {
        const askHarness = createAskRpcHarness()
        const ask = askHarness.setup()
        runtime = ask.runtime
        bindWorkstreamService(runtime, service)
        const avatar = setupAvatar({ settings: { enabled: false }, now: Date.now })
        const persistence = createInboxStoreHoldPersistence(avatar.stores.inbox)
        const deliver = vi.fn(async () => false)
        const hold = new AvatarHold({
          hostId: 'local',
          persistence,
          deliver,
          hasReceipt: () => false
        })
        const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local' })
        setAvatarHold(hold)
        setNeedsYouLedger(ledger)
        bindAvatarRuntime(runtime, avatar.runtime)
        bindAvatarStores(runtime, avatar.stores)
        const stopOffering = offerAsksToAvatar(
          ask.registry,
          (askId) => ask.askDb.getAsk(askId)?.request_id ?? null
        )
        const notices: DecisionNotice[] = []
        const decisions = new WorkstreamDecisions({
          workstreams: {
            get: (id) => service.get(id),
            resolveId: (id, caller) => service.resolveId(id, caller),
            mutate: (id, change) => service.mutate(id, change),
            activeIds: async () => (await service.list({})).map((summary) => summary.id)
          },
          registry: escalationAskRegistry(() => ask.registry),
          roleOf: (id, caller) => service.roleFor(id, caller),
          paneKeyFor: (record, target) => {
            const id = (target === 'liaison' ? record.liaison : record.orchestrator)?.agentSessionId
            return id ? paneKey(id) : null
          },
          avatar: { isPresent: isAvatarPresent, offer: offerToAvatar, resolve: resolveAvatarItem },
          canMove: () => true,
          now: Date.now,
          setTimer: () => () => {},
          signal: () => {},
          notify: (notice) => notices.push(notice),
          dismissNotice: () => {}
        })
        setWorkstreamDecisions(decisions)
        const dispatcher = new RpcDispatcher({
          runtime,
          methods: [...AVATAR_METHODS, ...NEEDS_YOU_METHODS]
        })
        const read = (method: string) =>
          dispatcher.dispatch(
            { id: method, authToken: 'fixture', method, params: {} },
            { caller: { kind: 'desktop' }, clientKind: 'runtime' }
          )

        try {
          const { created, orchestrator, liaison, user, terminalAgent } = await createWithLiaison()
          const other = await createWithLiaison()
          await decisions.start()
          if (state === 'held') {
            hold.setPresence({ avatarHostId: 'fixture-avatar', expiresAt: Date.now() + 60_000 })
          }
          const id = created.id
          const list = async () =>
            workstreamDecisionListResult.parse(
              await call('workstream.decisionList', { id, state: 'waiting-on-you' }, user)
            ).decisions
          const options = [{ id: 'leave', label: 'Leave unchanged' }]
          const request = async () =>
            workstreamDecisionRequestResult.parse(
              await call(
                'workstream.decisionRequest',
                { question: 'Change the label?', options },
                orchestrator
              )
            ).decision

          const filed = await request()
          expect(filed).toMatchObject({ state: 'awaiting-liaison', askId: null })
          const pass = { id, decisionId: filed.id, question: 'Keep the fixture label?' }
          for (const caller of [terminalAgent, orchestrator]) {
            await expect(call('workstream.decisionPass', pass, caller)).rejects.toMatchObject({
              reason: 'caller_not_allowed'
            })
          }
          await expect(call('workstream.decisionPass', pass, other.liaison)).rejects.toMatchObject({
            reason: 'other_workstream'
          })
          expect(await list()).toEqual([])
          expect(await ask.call('ask.snapshot', {})).toHaveProperty('asks', [])
          expect(await read('avatar.state')).toMatchObject({ ok: true, result: { items: [] } })

          const passed = workstreamDecisionPassResult.parse(
            await call('workstream.decisionPass', pass, liaison)
          ).decision
          const { askId } = passed
          expect(askId).toMatch(/^ask_/)
          if (askId === null) {
            throw new Error('The passed decision has no Ask')
          }
          expect(await list()).toEqual([passed])
          const liaisonPane = paneKey(created.liaison?.agentSessionId ?? '')
          expect(ask.registry.listOpen()).toEqual([
            { askId, paneKey: liaisonPane, requestId: expect.any(String) }
          ])
          expect(parseDecisionRequestId(ask.askDb.getAsk(askId)?.request_id ?? '')).toEqual({
            workstreamId: id,
            decisionId: filed.id
          })
          const snapshot = () =>
            ask.call(
              'ask.snapshot',
              { paneKey: liaisonPane },
              {
                caller: { kind: 'paired-device', deviceId: 'fixture-phone' },
                clientKind: 'mobile'
              }
            )
          const pending = await snapshot()
          expect(pending).toHaveProperty('asks', [
            expect.objectContaining({
              askId,
              origin: 'cli',
              spec: expect.objectContaining({
                questions: [expect.objectContaining({ question: pass.question })]
              })
            })
          ])
          const projected = {
            kind: 'workstream-decision',
            holdKey: `wsdec:${id}:${filed.id}`,
            state,
            source: {
              kind: 'workstream-decision',
              id: filed.id,
              workstreamId: id,
              worktreeId: created.home.workspaceKey
            },
            title: pass.question
          }
          const item = ledger.openItemForHoldKey(projected.holdKey)
          if (!item) {
            throw new Error('The passed decision has no waiting item')
          }
          const assertWaiting = async () => {
            const expected = [expect.objectContaining({ ...projected, id: item.id })]
            expect(await read('avatar.state')).toMatchObject({
              ok: true,
              result: { needsYou: state === 'held' ? 0 : 1, items: expected }
            })
            expect(await read('needsYou.snapshot')).toMatchObject({
              ok: true,
              result: { items: expected }
            })
          }
          await assertWaiting()
          await expect(call('workstream.decisionPass', pass, liaison)).rejects.toMatchObject({
            reason: 'decision_state'
          })
          expect(await snapshot()).toEqual(pending)
          await expect(
            ask.call(
              'ask.answer',
              { askId, answers: { answer: { value: 'leave', source: 'option' } } },
              terminalAgent
            )
          ).rejects.toMatchObject({ reason: 'decision_requires_user' })
          await expect(ask.call('ask.cancel', { askId }, liaison)).rejects.toMatchObject({
            reason: 'decision_requires_user'
          })
          expect(await snapshot()).toEqual(pending)

          await ask.call('ask.cancel', { askId }, user)
          await decisions.asks.reconcileEnded()
          expect(await list()).toMatchObject([
            { id: filed.id, state: 'waiting-on-you', askId: null }
          ])
          expect(await ask.call('ask.snapshot', {})).toHaveProperty('asks', [])
          expect(ask.registry.listOpen()).toEqual([])
          await assertWaiting()

          const answer = { id, decisionId: filed.id, optionId: 'leave' }
          await expect(call('workstream.decisionAnswer', answer, liaison)).rejects.toMatchObject({
            reason: 'agent_cannot_answer_decision'
          })
          expect(
            workstreamDecisionAnswerResult.parse(
              await call('workstream.decisionAnswer', answer, user)
            ).decision
          ).toMatchObject({
            state: 'settled',
            askId: null,
            settlement: { by: 'user', optionId: 'leave' }
          })
          expect(await list()).toEqual([])
          expect(await read('avatar.state')).toMatchObject({
            ok: true,
            result: { needsYou: 0, items: [] }
          })
          expect(await read('needsYou.snapshot')).toMatchObject({ ok: true, result: { items: [] } })
          expect(notices).toEqual([])
          expect(deliver).not.toHaveBeenCalled()
          hold.setPresence(null)

          const next = await request()
          await call('workstream.setLiaisonEnabled', { id, enabled: false }, user)
          await expect(
            call('workstream.decisionPass', { id, decisionId: next.id }, liaison)
          ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
          expect(ask.registry.listOpen()).toEqual([])
          await decisions.onLiaisonStopped(id)
          const [fallback] = await list()
          expect(fallback).toMatchObject({
            id: next.id,
            state: 'waiting-on-you',
            askId: expect.stringMatching(/^ask_/)
          })
          expect(ask.registry.listOpen()).toMatchObject([
            { askId: fallback?.askId, paneKey: paneKey(created.orchestrator.agentSessionId ?? '') }
          ])
          expect(notices).toMatchObject([{ notificationId: `ask-pending-${fallback?.askId}` }])
        } finally {
          decisions.stop()
          stopOffering()
          setNeedsYouLedger(null)
          setAvatarHold(null)
          ledger.dispose()
          hold.dispose()
          avatar.stores.database.close()
          askHarness.cleanup()
        }
      }
    )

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
