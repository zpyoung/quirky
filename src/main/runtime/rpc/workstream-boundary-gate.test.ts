import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskEnvelope } from '../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  ApprovalCategory,
  PublicMethodSpec
} from '../../../shared/public-rpc/public-method-spec'
import type * as PublicMethodsModule from '../../../shared/public-rpc/public-methods'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { isQuirkySessionId } from '../../../shared/quirky-session-address'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import { ApprovalGate, type ApprovalRegistry } from '../approvals/approval-gate'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session-record.test-fixture'
import type { OrchestrationSessionCaller } from '../orchestration/orchestration-caller-identity'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks,
  type WorkstreamWorkerHooks
} from '../orchestration/workstream-worker-hooks'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import type { RpcMethod, RpcRequest } from './core'
import { gatePublicContract } from './public-contract-gate'
import {
  assertOneOffWorkerStartAllowed,
  assertOneOffWorkerStartAllowedResolving,
  oneOffWorkerStartRefusal
} from './workstream-boundary-gate'
import type { OneOffRunInfo, Workstream } from '../../../shared/fork-workstreams/workstream-types'
import { OWNER_RPC_CALLER_SCOPE } from './rpc-caller-scope'

const sessionStoreRef = vi.hoisted((): { records: Map<string, AgentSessionRecord> | null } => ({
  records: null
}))
vi.mock('../orchestration/structured-session-lineage', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readAgentSessionRecordStore: () =>
    sessionStoreRef.records && {
      getRecord: (id: string) => sessionStoreRef.records?.get(id) ?? null,
      listRecords: () => [...(sessionStoreRef.records?.values() ?? [])]
    }
}))

const workstreamRef = vi.hoisted((): { record: unknown; registered: boolean } => ({
  record: null,
  registered: true
}))
vi.mock('./methods/fork-workstreams/workstream-rpc-caller', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  findWorkstreamService: () =>
    workstreamRef.registered ? { get: () => ({ workstream: workstreamRef.record }) } : undefined
}))

vi.mock('../../../shared/public-rpc/public-methods', async (importOriginal) => {
  const actual = await importOriginal<typeof PublicMethodsModule>()
  const { z } = await import('zod')
  const securitySpec: PublicMethodSpec = {
    method: 'test.securityMutation',
    cliPath: ['test', 'security-mutation'],
    summary: 'change a security setting',
    stability: 'stable',
    effect: 'mutate',
    params: null,
    result: z.unknown(),
    approvalCategory: 'security-settings',
    errors: ['needs_confirmation']
  }
  return {
    ...actual,
    publicSpecForMethod: (name: string) =>
      name === securitySpec.method ? securitySpec : actual.publicSpecForMethod(name)
  }
})

const WORKSTREAM_ID = 'ws-1'
const MEMBER_WORKTREE = 'wt-member'
const OUTSIDE_WORKTREE = 'wt-outside'
const REMOTE_ENVIRONMENT = 'server-1'
const REMOTE_ENVIRONMENT_ID = 'env-1'
const PUBLIC_READ = 'agentSession.history'
const PUBLIC_MUTATION = 'events.unsubscribe'

const originalHooks = getWorkstreamWorkerHooks()

function chatRecord(id: string, workspaceId: string): AgentSessionRecord {
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: id }))
  return { ...record, location: { ...record.location, workspaceId } }
}

function sessionId(value: string) {
  if (!isQuirkySessionId(value)) {
    throw new Error(`not a session id: ${value}`)
  }
  return value
}

const ORCHESTRATOR_SESSION = sessionId('orchestrator-session-1')
const LIAISON_SESSION = sessionId('liaison-session-1')

function orchestratorCaller(
  overrides: Partial<OrchestrationSessionCaller> = {}
): OrchestrationSessionCaller {
  return {
    address: `quirky_session_id:${ORCHESTRATOR_SESSION}`,
    terminalHandle: null,
    paneKey: null,
    quirkySessionId: ORCHESTRATOR_SESSION,
    sessionId: ORCHESTRATOR_SESSION,
    workspaceId: 'wt-home',
    ...overrides
  }
}

function liaisonCaller(): OrchestrationSessionCaller {
  return orchestratorCaller({
    address: `quirky_session_id:${LIAISON_SESSION}`,
    quirkySessionId: LIAISON_SESSION,
    sessionId: LIAISON_SESSION
  })
}

function installHooks(overrides: Partial<WorkstreamWorkerHooks> = {}): WorkstreamWorkerHooks {
  const hooks: WorkstreamWorkerHooks = {
    workstreamForRun: () => null,
    workstreamForOrchestratorSession: (id) => {
      if (id === ORCHESTRATOR_SESSION) {
        return { workstreamId: WORKSTREAM_ID, role: 'orchestrator' }
      }
      return id === LIAISON_SESSION ? { workstreamId: WORKSTREAM_ID, role: 'liaison' } : null
    },
    allocateBranch: () => Promise.resolve('branch'),
    registerOwnedMember: () => Promise.resolve(),
    isInsideWorkstream: (_workstreamId, target) => target.worktreeId === MEMBER_WORKTREE,
    approvesWorkerStartWithoutAsking: () => false,
    ...overrides
  }
  setWorkstreamWorkerHooks(hooks)
  return hooks
}

function createWorld() {
  const registered: { question: string; paneKey: string | null }[] = []
  let settle: (envelope: AskEnvelope) => void = () => {}
  const registry: ApprovalRegistry = {
    register: async (spec, origin) => {
      registered.push({ question: spec.questions[0].question, paneKey: origin.paneKey })
      return { askId: 'ask_1' }
    },
    waitChunk: (askId, chunkMs, signal) =>
      new Promise<AskEnvelope>((resolve) => {
        const pending: AskEnvelope = { status: 'pending', askId, instruction: 'wait' }
        const timer = setTimeout(() => resolve(pending), chunkMs)
        signal.addEventListener('abort', () => resolve(pending), { once: true })
        settle = (envelope) => {
          clearTimeout(timer)
          resolve(envelope)
        }
      }),
    cancel: () => ({ committed: true })
  }
  // every category set to 'agent' proves the forced path ignores the policy
  const approvalGate = new ApprovalGate({ readPolicy: () => ({}), registry: () => registry })
  const policyForSpy = vi.spyOn(approvalGate, 'policyFor')
  const requireSpy = vi.spyOn(approvalGate, 'require')
  const activityTrail = { record: vi.fn() }
  const terminals: Record<string, string> = {
    term_outside: OUTSIDE_WORKTREE,
    term_member: MEMBER_WORKTREE
  }
  const showScope = vi.fn(async (selector: string) => ({ id: selector }))
  const branches: Record<string, string> = {}
  const runtimeDouble = {
    showManagedWorktree: vi.fn(async (selector: string) => ({
      branch: branches[selector.slice('id:'.length)] ?? 'refs/heads/main'
    })),
    approvalGate,
    activityTrail,
    getTerminalPaneKey: vi.fn((_handle: string): string | null => null),
    getTerminalWorktreeIdForHandle: vi.fn(
      (handle: string): string | null => terminals[handle] ?? null
    ),
    showTerminalWorkspaceLaunchScope: showScope,
    resolveOrchestrationWorkerServer: vi.fn((selector: string) => {
      if (selector !== REMOTE_ENVIRONMENT) {
        throw new Error(`no saved environment ${selector}`)
      }
      return { environmentId: REMOTE_ENVIRONMENT_ID }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate and rpcContextFromTransport read only these members of the runtime.
  const runtime = runtimeDouble as unknown as QuirkyRuntimeService
  return {
    runtime,
    branches,
    registered,
    policyForSpy,
    requireSpy,
    showScope,
    activityTrail,
    answer: (value: boolean): void =>
      settle({
        status: 'answered',
        askId: 'ask_1',
        answers: { approve: { value, source: 'input' } },
        skipped: [],
        summary: ''
      })
  }
}

type World = ReturnType<typeof createWorld>

function createMethod(name: string): RpcMethod {
  return {
    name,
    permission: 'workspace',
    params: null,
    handler: vi.fn(async () => ({ done: true }))
  }
}

function createRequest(method: string, extra: Partial<RpcRequest> = {}): RpcRequest {
  return { id: 'req-1', authToken: 'token', method, ...extra }
}

function gate(
  world: World,
  method: string,
  request: Partial<RpcRequest>,
  orchestrationCaller: OrchestrationSessionCaller | undefined,
  params: unknown = { worktreeId: OUTSIDE_WORKTREE }
) {
  return gatePublicContract({
    runtime: world.runtime,
    method: createMethod(method),
    request: createRequest(method, request),
    params,
    callerScope: OWNER_RPC_CALLER_SCOPE,
    options: undefined,
    orchestrationCaller
  })
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

const CATEGORY_METHODS: readonly [ApprovalCategory, string, Partial<RpcRequest>][] = [
  ['file-overwrite-delete', 'git.push', { publicContract: 1, confirm: true }],
  ['workspace-delete', 'worktree.rm', { publicContract: 1, confirm: true }],
  ['chat-discard-rewind', 'agentSession.rewind', { publicContract: 1, confirm: true }],
  ['permission-answers', 'agentSession.respondToApproval', { publicContract: 1, confirm: true }],
  ['security-settings', 'test.securityMutation', { publicContract: 1 }]
]

describe('workstream boundary gate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installHooks()
  })

  afterEach(() => {
    sessionStoreRef.records = null
    setWorkstreamWorkerHooks(originalHooks)
    vi.useRealTimers()
  })

  it('applies permission policy to worker answers without client opt-in', async () => {
    const world = createWorld()
    const method = 'orchestration.approvalAnswer'
    const params = { dispatch: 'ctx_worker', prompt: 'permission-1', decision: 'deny' }
    await expect(gate(world, method, {}, undefined, params)).rejects.toMatchObject({
      code: 'needs_confirmation',
      reason: 'preview',
      data: { effects: [expect.stringContaining('one-time deny')] }
    })
    expect(world.requireSpy).not.toHaveBeenCalled()

    world.policyForSpy.mockReturnValue('ask')
    const gated = gate(world, method, { confirm: true }, undefined, params)
    const refused = expect(gated).rejects.toMatchObject({
      code: 'needs_confirmation',
      reason: 'declined'
    })
    await flush()
    expect(world.requireSpy.mock.calls[0][0]).toBe('permission-answers')
    world.answer(false)
    await refused
  })

  describe('an orchestrator changing a workspace outside its workstream', () => {
    it.each(CATEGORY_METHODS)(
      'forces approval for %s even when the policy says agent',
      async (category, method, extra) => {
        const world = createWorld()

        const gated = gate(world, method, extra, orchestratorCaller())
        await flush()
        world.answer(true)

        await expect(gated).resolves.toMatchObject({ name: method })
        expect(world.requireSpy).toHaveBeenCalledTimes(1)
        expect(world.requireSpy.mock.calls[0][0]).toBe(category)
        expect(world.policyForSpy).not.toHaveBeenCalled()
      }
    )

    it('proceeds only once approved and fails like a denied approval when declined', async () => {
      const world = createWorld()

      const gated = gate(
        world,
        'git.push',
        { publicContract: 1, confirm: true },
        orchestratorCaller()
      )
      const assertion = expect(gated).rejects.toMatchObject({
        name: 'PublicRpcError',
        code: 'needs_confirmation',
        reason: 'declined'
      })
      await flush()
      world.answer(false)

      await assertion
    })

    it('uses file-overwrite-delete for a mutation with no category of its own', async () => {
      const world = createWorld()

      const gated = gate(world, PUBLIC_MUTATION, { publicContract: 1 }, orchestratorCaller())
      await flush()
      world.answer(true)
      await gated

      expect(world.requireSpy.mock.calls[0][0]).toBe('file-overwrite-delete')
    })

    it('names the workstream boundary in the reason passed to require', async () => {
      const world = createWorld()

      const gated = gate(
        world,
        'git.push',
        { publicContract: 1, confirm: true },
        orchestratorCaller()
      )
      await flush()
      world.answer(true)
      await gated

      expect(world.requireSpy.mock.calls[0][4]).toMatchObject({
        reason: expect.stringContaining(WORKSTREAM_ID),
        worktreeId: OUTSIDE_WORKTREE
      })
      expect(world.registered[0].question).toContain('outside workstream ws-1')
    })

    it("renders the card in the orchestrator's own chat pane", async () => {
      const world = createWorld()

      const gated = gate(
        world,
        'git.push',
        { publicContract: 1, confirm: true },
        orchestratorCaller()
      )
      await flush()
      world.answer(true)
      await gated

      expect(world.registered[0].paneKey).toBe(
        structuredAgentSessionPaneKey(
          structuredAgentSessionTabId(ORCHESTRATOR_SESSION),
          ORCHESTRATOR_SESSION
        )
      )
    })

    it('still gates a legacy destructive call that did not opt into the public contract', async () => {
      const world = createWorld()

      const gated = gate(world, 'worktree.rm', {}, orchestratorCaller())
      expect(gated).not.toBeNull()
      await flush()
      world.answer(true)

      await expect(gated).resolves.toMatchObject({ name: 'worktree.rm' })
      expect(world.requireSpy).toHaveBeenCalledTimes(1)
      expect(world.requireSpy.mock.calls[0][0]).toBe('workspace-delete')
    })

    it('records an approved public mutation against the orchestrator', async () => {
      const world = createWorld()

      const gated = gate(world, PUBLIC_MUTATION, {}, orchestratorCaller())
      await flush()
      world.answer(true)
      const method = await gated
      await method?.handler({}, { runtime: world.runtime })

      expect(world.activityTrail.record).toHaveBeenCalledWith(
        expect.objectContaining({ method: PUBLIC_MUTATION, workspaceId: OUTSIDE_WORKTREE })
      )
    })
  })

  describe('mutations the classification does not mark as destructive', () => {
    async function expectForced(gated: ReturnType<typeof gate>, world: World, method: string) {
      expect(gated).not.toBeNull()
      await flush()
      world.answer(true)
      await expect(gated).resolves.toMatchObject({ name: method })
      expect(world.requireSpy).toHaveBeenCalledTimes(1)
      expect(world.requireSpy.mock.calls[0][4]).toMatchObject({
        reason: expect.stringContaining(WORKSTREAM_ID)
      })
      expect(world.policyForSpy).not.toHaveBeenCalled()
    }

    it('forces approval for a file write to a non-member worktree', async () => {
      const world = createWorld()

      const gated = gate(world, 'files.write', {}, orchestratorCaller(), {
        worktree: `id:${OUTSIDE_WORKTREE}`,
        relativePath: 'a.txt',
        content: 'x'
      })

      await expectForced(gated, world, 'files.write')
      expect(world.requireSpy.mock.calls[0][0]).toBe('file-overwrite-delete')
    })

    it('forces approval for typing into a non-member terminal', async () => {
      const world = createWorld()

      const gated = gate(world, 'terminal.send', {}, orchestratorCaller(), {
        terminal: 'term_outside',
        text: 'ls'
      })

      await expectForced(gated, world, 'terminal.send')
      expect(world.requireSpy.mock.calls[0][4]).toMatchObject({ worktreeId: OUTSIDE_WORKTREE })
    })

    it('forces approval for starting a worker in an existing non-member worktree', async () => {
      const world = createWorld()

      const gated = gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), {
        worktree: `id:${OUTSIDE_WORKTREE}`,
        from: 'handle'
      })

      await expectForced(gated, world, 'orchestration.workerStart')
    })

    it('forces approval for a message to a chat in a non-member worktree', async () => {
      const chat = sessionId('chat-outside-1')
      sessionStoreRef.records = new Map([[chat, chatRecord(chat, OUTSIDE_WORKTREE)]])
      const world = createWorld()

      const gated = gate(world, 'agentSession.send', {}, orchestratorCaller(), {
        envelope: { sessionId: chat }
      })

      await expectForced(gated, world, 'agentSession.send')
      expect(world.requireSpy.mock.calls[0][4]).toMatchObject({ worktreeId: OUTSIDE_WORKTREE })
    })

    it.each([
      ['a terminal in a member worktree', 'terminal.send', { terminal: 'term_member' }],
      ['a file write in a member worktree', 'files.write', { worktree: `id:${MEMBER_WORKTREE}` }],
      [
        'a worker start in a member worktree',
        'orchestration.workerStart',
        { worktree: `id:${MEMBER_WORKTREE}` }
      ],
      ['a terminal that no longer resolves', 'terminal.send', { terminal: 'term_gone' }]
    ])('leaves %s alone', async (_label, method, params) => {
      const world = createWorld()

      const gated = gate(world, method, {}, orchestratorCaller(), params)

      expect(gated).not.toBeNull()
      await expect(gated).resolves.toMatchObject({ name: method })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it('leaves a message to a chat in a member worktree alone', async () => {
      const chat = sessionId('chat-member-1')
      sessionStoreRef.records = new Map([[chat, chatRecord(chat, MEMBER_WORKTREE)]])
      const world = createWorld()

      const gated = gate(world, 'agentSession.send', {}, orchestratorCaller(), {
        envelope: { sessionId: chat }
      })

      await expect(gated).resolves.toMatchObject({ name: 'agentSession.send' })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it.each([
      ['creating a top-level worktree', { worktree: 'new-top-level' }],
      ['creating a child worktree', { worktree: 'new-child' }],
      ['the caller own worktree', { worktree: 'current' }],
      ['no placement', {}],
      ['creating a remote top-level worktree', { worktree: 'new-top-level', on: 'server-1' }]
    ])('does not treat a worker start with %s as a write to an existing worktree', (_l, params) => {
      const world = createWorld()

      const gated = gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), {
        from: 'handle',
        ...params
      })

      expect(gated).toBeNull()
    })
  })

  describe('worker starts the workstream already covers', () => {
    it('leaves a worktree on the branch base alone, passing the branch to the hook', async () => {
      const isInsideWorkstream = vi.fn(
        (_id: string, target: { branch?: string }) => target.branch === 'zpyoung/ws-1-2'
      )
      installHooks({ isInsideWorkstream })
      const world = createWorld()
      world.branches[OUTSIDE_WORKTREE] = 'refs/heads/zpyoung/ws-1-2'

      await gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), {
        worktree: `id:${OUTSIDE_WORKTREE}`,
        from: 'handle'
      })

      expect(world.requireSpy).not.toHaveBeenCalled()
      expect(isInsideWorkstream).toHaveBeenCalledWith(WORKSTREAM_ID, {
        hostId: 'local',
        worktreeId: OUTSIDE_WORKTREE,
        branch: 'zpyoung/ws-1-2'
      })
    })

    it('skips the question for a worker start the user approves in advance, and only for that', async () => {
      installHooks({ approvesWorkerStartWithoutAsking: () => true })
      const world = createWorld()

      await gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), {
        worktree: `id:${OUTSIDE_WORKTREE}`,
        from: 'handle'
      })
      expect(world.requireSpy).not.toHaveBeenCalled()

      const send = gate(world, 'terminal.send', {}, orchestratorCaller(), {
        terminal: 'term_outside',
        text: 'ls'
      })
      await flush()
      world.answer(true)
      await expect(send).resolves.toMatchObject({ name: 'terminal.send' })
      expect(world.requireSpy).toHaveBeenCalledTimes(1)
    })
  })

  describe('an approval the orchestrator stopped waiting on', () => {
    const start = { worktree: `id:${OUTSIDE_WORKTREE}`, from: 'handle', spec: 'do it' }

    it('stays open, and a repeat of the same start rejoins it and proceeds once approved', async () => {
      const onLateApproval = vi.fn()
      installHooks({ onLateApproval })
      const world = createWorld()

      const first = gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), {
        ...start,
        timeoutMs: 60_000
      })
      const firstOutcome = expect(first).rejects.toMatchObject({
        code: 'needs_confirmation',
        data: { approvalOpen: true }
      })
      await vi.advanceTimersByTimeAsync(600_000)
      await firstOutcome

      const repeat = gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), {
        ...start,
        timeoutMs: 120_000
      })
      await flush()
      world.answer(true)

      await expect(repeat).resolves.toMatchObject({ name: 'orchestration.workerStart' })
      expect(world.registered).toHaveLength(1)
      await flush()
      expect(onLateApproval).not.toHaveBeenCalled()
    })

    it('tells the orchestrator when the user answers after it gave up', async () => {
      const onLateApproval = vi.fn()
      installHooks({ onLateApproval })
      const world = createWorld()

      const first = gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), start)
      const firstOutcome = expect(first).rejects.toMatchObject({ code: 'needs_confirmation' })
      await vi.advanceTimersByTimeAsync(600_000)
      await firstOutcome
      world.answer(true)
      await flush()

      expect(onLateApproval).toHaveBeenCalledWith(WORKSTREAM_ID, {
        summary: expect.any(String),
        approved: true
      })
    })
  })

  describe('a worker started in an existing worktree on another host', () => {
    const remoteHostId = toRuntimeExecutionHostId(REMOTE_ENVIRONMENT_ID)

    function startOnRemote(world: World, worktree: string, on = REMOTE_ENVIRONMENT) {
      return gate(world, 'orchestration.workerStart', {}, orchestratorCaller(), {
        from: 'handle',
        worktree,
        on
      })
    }

    beforeEach(() => {
      installHooks({
        isInsideWorkstream: (_id, target) =>
          target.hostId === remoteHostId && target.worktreeId === MEMBER_WORKTREE
      })
    })

    it('forces approval for a remote worktree that is not a member', async () => {
      const world = createWorld()

      const gated = startOnRemote(world, `id:${OUTSIDE_WORKTREE}`)
      expect(gated).not.toBeNull()
      await flush()
      world.answer(true)

      await expect(gated).resolves.toMatchObject({ name: 'orchestration.workerStart' })
      expect(world.requireSpy).toHaveBeenCalledTimes(1)
      expect(world.requireSpy.mock.calls[0][4]).toMatchObject({
        reason: expect.stringContaining(WORKSTREAM_ID)
      })
    })

    it('leaves a remote worktree that is a member alone', async () => {
      const world = createWorld()

      const gated = startOnRemote(world, `id:${MEMBER_WORKTREE}`)

      await expect(gated).resolves.toMatchObject({ name: 'orchestration.workerStart' })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it('forces approval for a remote worktree id that exists only as a member of another host', async () => {
      const world = createWorld()
      installHooks({
        isInsideWorkstream: (_id, target) =>
          target.hostId === toRuntimeExecutionHostId('env-other') &&
          target.worktreeId === MEMBER_WORKTREE
      })

      const gated = startOnRemote(world, `id:${MEMBER_WORKTREE}`)
      await flush()
      world.answer(true)
      await gated

      expect(world.requireSpy).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['a selector this host cannot read as an id', REMOTE_ENVIRONMENT, 'feature-branch'],
      ['an environment that no longer resolves', 'server-gone', `id:${MEMBER_WORKTREE}`]
    ])('fails closed for %s', async (_label, on, worktree) => {
      const world = createWorld()

      const gated = startOnRemote(world, worktree, on)
      await flush()
      world.answer(true)
      await gated

      expect(world.requireSpy).toHaveBeenCalledTimes(1)
      expect(world.showScope).not.toHaveBeenCalled()
    })
  })

  describe('who an orchestrator call is attributed to', () => {
    const orchestrator = expect.objectContaining({
      kind: 'agent-session',
      agentSessionId: ORCHESTRATOR_SESSION,
      worktreeId: 'wt-home'
    })

    async function approveAndSettle(world: World, request: Partial<RpcRequest>) {
      const gated = gate(world, PUBLIC_MUTATION, request, orchestratorCaller())
      await flush()
      world.answer(true)
      const method = await gated
      await method?.handler({}, { runtime: world.runtime })
    }

    it('names the verified session on the approval and the activity entry when no hint is sent', async () => {
      const world = createWorld()

      await approveAndSettle(world, { publicContract: 1 })

      expect(world.requireSpy.mock.calls[0][1]).toEqual(orchestrator)
      expect(world.activityTrail.record).toHaveBeenCalledWith(
        expect.objectContaining({ caller: orchestrator })
      )
    })

    it('ignores a hint that names another session, worktree, role or terminal', async () => {
      const world = createWorld()
      vi.spyOn(world.runtime, 'getTerminalPaneKey').mockReturnValue('pane-from-hint')

      await approveAndSettle(world, {
        publicContract: 1,
        caller: {
          role: 'brain',
          agentSessionId: 'some-other-session',
          worktreeId: 'wt-other',
          terminalHandle: 'term_other'
        }
      })

      expect(world.requireSpy.mock.calls[0][1]).toEqual(orchestrator)
      expect(world.requireSpy.mock.calls[0][4]).toMatchObject({
        paneKey: structuredAgentSessionPaneKey(
          structuredAgentSessionTabId(ORCHESTRATOR_SESSION),
          ORCHESTRATOR_SESSION
        )
      })
      expect(world.activityTrail.record).toHaveBeenCalledWith(
        expect.objectContaining({ caller: orchestrator })
      )
    })

    it('keeps attributing a session that orchestrates no workstream by its hint', async () => {
      const world = createWorld()
      const other = sessionId('some-other-session')

      const gated = gate(
        world,
        PUBLIC_MUTATION,
        { publicContract: 1, caller: { agentSessionId: 'hinted-session' } },
        orchestratorCaller({ sessionId: other, quirkySessionId: other })
      )
      const method = await gated
      await method?.handler({}, { runtime: world.runtime })

      expect(world.activityTrail.record).toHaveBeenCalledWith(
        expect.objectContaining({
          caller: expect.objectContaining({ agentSessionId: 'hinted-session' })
        })
      )
    })
  })

  describe('calls the boundary leaves alone', () => {
    it('does not force approval for a member workspace and applies the normal policy', async () => {
      const world = createWorld()

      const gated = gate(
        world,
        'git.push',
        { publicContract: 1, confirm: true },
        orchestratorCaller(),
        { worktreeId: MEMBER_WORKTREE }
      )

      await expect(gated).resolves.toMatchObject({ name: 'git.push' })
      expect(world.requireSpy).not.toHaveBeenCalled()
      expect(world.policyForSpy).toHaveBeenCalledWith('file-overwrite-delete')
    })

    it('does not gate a read on a workspace outside the workstream', async () => {
      const world = createWorld()

      const opted = gate(world, PUBLIC_READ, { publicContract: 1 }, orchestratorCaller())
      const legacy = gate(world, PUBLIC_READ, {}, orchestratorCaller())

      await expect(opted).resolves.toMatchObject({ name: PUBLIC_READ })
      expect(legacy).toBeNull()
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it('does not check a method that names no target workspace', async () => {
      const world = createWorld()

      const gated = gate(world, PUBLIC_MUTATION, { publicContract: 1 }, orchestratorCaller(), {})

      await expect(gated).resolves.toMatchObject({ name: PUBLIC_MUTATION })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it('asks nothing for the workstream home folder', async () => {
      installHooks({ isInsideWorkstream: (_id, target) => target.worktreeId === 'wt-home' })
      const world = createWorld()

      const gated = gate(
        world,
        'git.push',
        { publicContract: 1, confirm: true },
        orchestratorCaller(),
        { worktreeId: 'wt-home' }
      )

      await expect(gated).resolves.toMatchObject({ name: 'git.push' })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })
  })

  describe('the workstream liaison', () => {
    it.each([
      ['workstream.decisionSettle', { decisionId: 'dec_1', precedentId: 'dec_0', optionId: 'yes' }],
      ['workstream.decisionPass', { decisionId: 'dec_1' }],
      ['workstream.directive', { text: 'Hold the release' }],
      ['workstream.ruleAdd', { text: 'Prefer the existing endpoint' }]
    ])('does not force approval for %s', async (method, params) => {
      const world = createWorld()

      const legacy = gate(world, method, {}, liaisonCaller(), params)
      const opted = gate(world, method, { publicContract: 1 }, liaisonCaller(), params)

      expect(legacy).toBeNull()
      await expect(opted).resolves.toMatchObject({ name: method })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it.each(CATEGORY_METHODS)(
      'forces approval for %s against a workspace outside its workstream, like the orchestrator',
      async (category, method, extra) => {
        const world = createWorld()

        const gated = gate(world, method, extra, liaisonCaller())
        await flush()
        world.answer(true)

        await expect(gated).resolves.toMatchObject({ name: method })
        expect(world.requireSpy).toHaveBeenCalledTimes(1)
        expect(world.requireSpy.mock.calls[0][0]).toBe(category)
        expect(world.policyForSpy).not.toHaveBeenCalled()
      }
    )

    it('leaves a mutation against a member workspace to the normal policy', async () => {
      const world = createWorld()

      const gated = gate(world, 'git.push', { publicContract: 1, confirm: true }, liaisonCaller(), {
        worktreeId: MEMBER_WORKTREE
      })

      await expect(gated).resolves.toMatchObject({ name: 'git.push' })
      expect(world.requireSpy).not.toHaveBeenCalled()
      expect(world.policyForSpy).toHaveBeenCalledWith('file-overwrite-delete')
    })

    it('asks in the liaison own chat pane', async () => {
      const world = createWorld()

      const gated = gate(world, 'git.push', { publicContract: 1, confirm: true }, liaisonCaller())
      await flush()
      world.answer(true)
      await gated

      expect(world.registered[0]?.paneKey).toBe(
        structuredAgentSessionPaneKey(structuredAgentSessionTabId(LIAISON_SESSION), LIAISON_SESSION)
      )
    })
  })

  describe('callers that are not verified orchestrators', () => {
    it('does not treat a brain role hint without a verified session as an orchestrator', async () => {
      const world = createWorld()

      const legacy = gate(world, 'worktree.rm', { caller: { role: 'brain' } }, undefined)
      const opted = gate(
        world,
        'git.push',
        {
          publicContract: 1,
          confirm: true,
          caller: { role: 'brain', agentSessionId: ORCHESTRATOR_SESSION }
        },
        undefined
      )

      expect(legacy).toBeNull()
      await expect(opted).resolves.toMatchObject({ name: 'git.push' })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it('leaves a verified session that orchestrates no workstream untouched', async () => {
      const world = createWorld()
      const other = sessionId('some-other-session')

      const legacy = gate(
        world,
        'worktree.rm',
        {},
        orchestratorCaller({ sessionId: other, quirkySessionId: other })
      )
      const opted = gate(
        world,
        'git.push',
        { publicContract: 1, confirm: true },
        orchestratorCaller({ sessionId: other, quirkySessionId: other })
      )

      expect(legacy).toBeNull()
      await expect(opted).resolves.toMatchObject({ name: 'git.push' })
      expect(world.requireSpy).not.toHaveBeenCalled()
    })

    it('leaves the default no-op hooks port with no effect', async () => {
      setWorkstreamWorkerHooks(originalHooks)
      const world = createWorld()

      const legacy = gate(world, 'worktree.rm', {}, orchestratorCaller())

      expect(legacy).toBeNull()
    })
  })
})

describe('one-off worker starts', () => {
  const oneOff: OneOffRunInfo = {
    workspaceKey: `worktree:${MEMBER_WORKTREE}`,
    hostId: 'local',
    workspaceLabel: 'feature/one-off',
    goal: 'ship it',
    startedBy: { kind: 'user' },
    startedAt: '2026-12-09T00:00:00.000Z',
    outcome: null,
    prUrl: null
  }
  const runtime = createWorld().runtime

  beforeEach(() => {
    workstreamRef.registered = true
  })

  function workstreamRecord(info: OneOffRunInfo | null): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only `oneOff` from the record.
    workstreamRef.record = { oneOff: info } as Pick<Workstream, 'oneOff'>
  }

  it('refuses a start that would create a worktree and names the member', () => {
    workstreamRecord(oneOff)
    expect(() =>
      assertOneOffWorkerStartAllowed(runtime, WORKSTREAM_ID, { kind: 'creates-worktree' })
    ).toThrow(/feature\/one-off/)
  })

  it('refuses a start in a workspace other than the member', () => {
    workstreamRecord(oneOff)
    expect(() =>
      assertOneOffWorkerStartAllowed(runtime, WORKSTREAM_ID, {
        kind: 'existing',
        hostId: oneOff.hostId,
        worktreeId: OUTSIDE_WORKTREE
      })
    ).toThrow(/feature\/one-off/)
  })

  it('refuses the member id on another host', () => {
    expect(
      oneOffWorkerStartRefusal(oneOff, {
        kind: 'existing',
        hostId: toRuntimeExecutionHostId(REMOTE_ENVIRONMENT_ID),
        worktreeId: MEMBER_WORKTREE
      })
    ).not.toBeNull()
  })

  it('allows a start in the member', () => {
    workstreamRecord(oneOff)
    expect(() =>
      assertOneOffWorkerStartAllowed(runtime, WORKSTREAM_ID, {
        kind: 'existing',
        hostId: oneOff.hostId,
        worktreeId: MEMBER_WORKTREE
      })
    ).not.toThrow()
  })

  it('allows an identity: or path: selector whose resolved worktree is the member', async () => {
    workstreamRecord(oneOff)
    await expect(
      assertOneOffWorkerStartAllowedResolving(runtime, WORKSTREAM_ID, async () => ({
        kind: 'existing',
        hostId: oneOff.hostId,
        worktreeId: MEMBER_WORKTREE
      }))
    ).resolves.toBeUndefined()
  })

  it('refuses a selector the host resolves to another workspace', async () => {
    workstreamRecord(oneOff)
    await expect(
      assertOneOffWorkerStartAllowedResolving(runtime, WORKSTREAM_ID, async () => ({
        kind: 'existing',
        hostId: oneOff.hostId,
        worktreeId: OUTSIDE_WORKTREE
      }))
    ).rejects.toThrow(/feature\/one-off/)
  })

  it('skips the lookup for an ordinary workstream', async () => {
    workstreamRecord(null)
    const resolveTarget = vi.fn()
    await assertOneOffWorkerStartAllowedResolving(runtime, WORKSTREAM_ID, resolveTarget)
    expect(resolveTarget).not.toHaveBeenCalled()
  })

  it('allows a start when the runtime has no workstream service', () => {
    workstreamRef.registered = false
    expect(() =>
      assertOneOffWorkerStartAllowed(runtime, WORKSTREAM_ID, { kind: 'creates-worktree' })
    ).not.toThrow()
  })

  it('leaves an ordinary workstream unrestricted', () => {
    workstreamRecord(null)
    expect(() =>
      assertOneOffWorkerStartAllowed(runtime, WORKSTREAM_ID, { kind: 'creates-worktree' })
    ).not.toThrow()
  })
})
