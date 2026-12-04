import '../../../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationDb } from '../../../../orchestration/db'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks,
  type WorkstreamWorkerHooks
} from '../../../../orchestration/workstream-worker-hooks'
import { WorkerStartParams } from '../../../../../../shared/rpc-contract/orchestration-worker-start-params'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { launchFederatedWorkerAgent } from '../federation/federated-worker-agent-launch'
import { FederationAttachStartParams } from '../federation/federation-start-schema'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerStart reads only the fields each stubbed runtime result supplies.
const partialRuntimeResult = (value: object): never => value as never

describe('workstream worker branch and membership', () => {
  const coordinatorPaneKey = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const previousHooks = getWorkstreamWorkerHooks()
  let db: OrchestrationDb
  let runtime: QuirkyRuntimeService
  let runId: string
  let allocateBranch: ReturnType<typeof vi.fn<WorkstreamWorkerHooks['allocateBranch']>>
  let registerOwnedMember: ReturnType<typeof vi.fn<WorkstreamWorkerHooks['registerOwnedMember']>>

  function installWorkstreamHooks(): void {
    allocateBranch = vi.fn<WorkstreamWorkerHooks['allocateBranch']>(() =>
      Promise.resolve('you/acme-412')
    )
    registerOwnedMember = vi.fn<WorkstreamWorkerHooks['registerOwnedMember']>(() =>
      Promise.resolve()
    )
    setWorkstreamWorkerHooks({
      ...previousHooks,
      workstreamForRun: (id) => (id === runId ? { workstreamId: 'ws_1', workerCap: 8 } : null),
      allocateBranch,
      registerOwnedMember
    })
  }

  function workerStartParams(overrides: Record<string, unknown> = {}, taskId?: string) {
    const task = taskId ?? db.createTask({ spec: 'branch task', runId }).id
    return WorkerStartParams.parse({
      task,
      from: 'term_coord',
      worktree: 'new-top-level',
      name: 'branch-worker',
      agent: 'codex',
      ...overrides
    })
  }

  async function startViaHandler(overrides: Record<string, unknown> = {}) {
    const method = ORCHESTRATION_METHODS.find(
      (candidate) => candidate.name === 'orchestration.workerStart'
    )
    if (!method) {
      throw new Error('workerStart method is not registered')
    }
    return method.handler(workerStartParams(overrides), { runtime })
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runtime = new QuirkyRuntimeService()
    runtime.setOrchestrationDb(db)
    runId = db.createRun({
      objective: 'workstream branch',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey
    }).id
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? coordinatorPaneKey
        : handle === 'term_worker'
          ? 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
          : null
    )
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle === 'term_worker' ? 'runtime_test:term_worker:1' : null
    )
    vi.spyOn(runtime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue(
      partialRuntimeResult({
        handle: 'term_coord',
        worktreeId: 'repo::parent',
        status: 'running'
      })
    )
    vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue(
      partialRuntimeResult({
        id: 'repo::parent',
        repoId: 'repo'
      })
    )
    vi.spyOn(runtime, 'showRepo').mockResolvedValue(
      partialRuntimeResult({ id: 'repo', kind: 'git' })
    )
    vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue(
      partialRuntimeResult({
        worktree: { id: 'repo::created', repoId: 'repo' },
        startupTerminal: { spawned: true, handle: 'term_worker' },
        setupReceipt: {
          requested: 'run',
          hookFound: false,
          startupPolicy: 'start-immediately',
          state: 'not_configured'
        }
      })
    )
    vi.spyOn(runtime, 'createTerminal')
    vi.spyOn(runtime, 'listTerminals').mockResolvedValue(
      partialRuntimeResult({
        terminals: [{ handle: 'term_worker', title: 'Codex' }],
        totalCount: 1,
        truncated: false
      })
    )
    vi.spyOn(runtime, 'waitForTerminal').mockResolvedValue({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    vi.spyOn(runtime, 'waitForSetupTerminalCompletion').mockReturnValue(
      new Promise(() => undefined)
    )
    vi.spyOn(runtime, 'getTerminalOrchestrationCliCommand').mockReturnValue('quirky')
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_worker',
      accepted: true,
      bytesWritten: 1
    })
  })

  afterEach(() => {
    setWorkstreamWorkerHooks(previousHooks)
    db.close()
    vi.restoreAllMocks()
  })

  it('creates a workstream Run’s new worktree on the allocated branch and registers it as owned', async () => {
    installWorkstreamHooks()

    const result = await startViaHandler()

    expect(result).toMatchObject({ state: 'ready' })
    expect(allocateBranch).toHaveBeenCalledWith('ws_1', { hostId: 'local', repoId: 'repo' })
    expect(runtime.createManagedWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ branchNameOverride: 'you/acme-412' })
    )
    expect(registerOwnedMember).toHaveBeenCalledWith('ws_1', {
      hostId: 'local',
      workspaceKey: 'worktree:repo::created',
      branch: 'you/acme-412'
    })
  })

  it('allocates for a new-child worktree too', async () => {
    installWorkstreamHooks()

    await startViaHandler({ worktree: 'new-child' })

    expect(runtime.createManagedWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ branchNameOverride: 'you/acme-412' })
    )
  })

  it('still starts the worker when registering the member fails', async () => {
    installWorkstreamHooks()
    registerOwnedMember.mockRejectedValue(new Error('workstream store offline'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await startViaHandler()

    expect(result).toMatchObject({
      state: 'ready',
      workstreamMembership: {
        workstreamId: 'ws_1',
        registered: false,
        reason: 'workstream store offline'
      }
    })
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('workstream member not registered'),
      'ws_1',
      'repo::created',
      expect.any(Error)
    )
  })

  describe('from an orchestrator in its folder workspace', () => {
    beforeEach(() => {
      vi.mocked(runtime.showTerminal).mockResolvedValue(
        partialRuntimeResult({ handle: 'term_coord', worktreeId: 'folder:home', status: 'running' })
      )
    })

    it.each(['new-top-level', 'new-child'])(
      'creates a %s worktree in the named repo and registers it as owned',
      async (worktree) => {
        installWorkstreamHooks()

        const result = await startViaHandler({ worktree, repo: 'repo' })

        expect(result).toMatchObject({
          state: 'ready',
          workstreamMembership: { workstreamId: 'ws_1', registered: true }
        })
        // a folder has no worktree record, so looking one up was the selector_not_found
        expect(runtime.showManagedWorktree).not.toHaveBeenCalled()
        expect(runtime.createManagedWorktree).toHaveBeenCalledWith(
          expect.objectContaining({
            repoSelector: 'repo',
            branchNameOverride: 'you/acme-412',
            lineage: expect.objectContaining({ parentWorktree: undefined, noParent: true })
          })
        )
        expect(registerOwnedMember).toHaveBeenCalledWith('ws_1', {
          hostId: 'local',
          workspaceKey: 'worktree:repo::created',
          branch: 'you/acme-412'
        })
      }
    )

    it('refuses without --repo before any effect', async () => {
      installWorkstreamHooks()

      await expect(startViaHandler()).rejects.toMatchObject({ code: 'invalid_argument' })
      expect(allocateBranch).not.toHaveBeenCalled()
      expect(runtime.createManagedWorktree).not.toHaveBeenCalled()
    })
  })

  it('leaves a Run outside any workstream on the host-derived branch', async () => {
    const result = await startViaHandler()

    expect(result).toMatchObject({ state: 'ready' })
    const request = vi.mocked(runtime.createManagedWorktree).mock.calls[0]?.[0]
    expect(request).not.toHaveProperty('branchNameOverride')
  })

  it('forwards the branch to the remote host’s worktree creation', async () => {
    const createManagedWorktree = vi.fn(async () => ({
      worktree: { id: 'repo::remote-wt', repoId: 'repo', branch: 'refs/heads/you/acme-412' },
      startupTerminal: { handle: 'term_agent' },
      setupReceipt: {
        hookFound: false,
        startupPolicy: 'start-immediately',
        state: 'not_configured'
      }
    }))
    const remoteRuntime = {
      createManagedWorktree,
      listTerminals: vi.fn(async () => ({ terminals: [] })),
      getClientSettings: vi.fn(() => ({})),
      getStructuredAgentSessionCreateSupport: vi.fn(async () => ({ supported: false }))
    }

    const launched = await launchFederatedWorkerAgent({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch calls only the methods faked here.
      runtime: remoteRuntime as unknown as QuirkyRuntimeService,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch records only attachment stages.
      db: { recordRemoteAttachmentStage: vi.fn() } as unknown as OrchestrationDb,
      params: FederationAttachStartParams.parse({
        runId: 'run_home',
        dispatchId: 'ctx_remote',
        taskId: 'task_remote',
        taskSpec: 'remote work',
        protocolVersion: 3,
        worktree: 'new-top-level',
        repo: 'repo',
        name: 'remote-wt',
        agent: 'claude'
      }),
      agent: 'claude',
      launchPreferences: undefined,
      branch: 'you/acme-412',
      setupSource: 'orchestration_default',
      effects: [],
      onSetup: () => {},
      onStage: () => {}
    })

    expect(createManagedWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ branchNameOverride: 'you/acme-412' })
    )
    expect(launched.branch).toBe('you/acme-412')
  })
})
