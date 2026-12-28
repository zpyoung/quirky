/**
 * End of the seam: `orchestration.workerStart` starts a terminal agent unless its caller asks for a
 * chat (`--agent chat --engine <x>`), and refuses a chat it cannot start rather than starting a
 * terminal in its place.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import { OrchestrationDb } from '../../orchestration/db'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import { structuredAgentRoster } from '../../structured-agent-roster'
import { testPluginRegistration } from '../../structured-agent-roster.test-support'
import { ORCHESTRATION_METHODS } from './orchestration'

const STRUCTURED_HANDLE = 'structworker_abc'
// A real Quirky session ID: a minted worker's preamble names it by this, not its handle.
const STRUCTURED_SESSION_ID = '9c2e4b7a-1d3f-4a6e-8b5c-7f0a2d9e6c41'
const TERMINAL_HANDLE = 'term_worker'

const createStructuredWorkerSessionForWorktree = vi.fn(
  async (args: { effects: { kind: string }[] }) => {
    args.effects.push({ kind: 'terminal' })
    return { identity: { handle: STRUCTURED_HANDLE, sessionId: STRUCTURED_SESSION_ID }, host: {} }
  }
)
const createExistingWorktreeWorkerTerminal = vi.fn(async () => ({ handle: TERMINAL_HANDLE }))
const sendStructuredWorkerPreamble = vi.fn(async (_args: { preamble: string }) => 'accepted')

vi.mock('./orchestration/worker/worker-topology', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createStructuredWorkerSessionForWorktree: (args: never) =>
    createStructuredWorkerSessionForWorktree(args),
  createExistingWorktreeWorkerTerminal: () => createExistingWorktreeWorkerTerminal()
}))
vi.mock('./orchestration/federation/federated-worker-start', () => ({
  startFederatedWorker: async () => ({ state: 'ready', dispatchId: 'ctx_remote' })
}))
vi.mock('./orchestration-structured-worker-session', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendStructuredWorkerPreamble: (args: { preamble: string }) => sendStructuredWorkerPreamble(args),
  releaseStructuredWorkerSession: () => {},
  discardStructuredWorkerSession: async () => {}
}))

const CHAT = { agent: 'chat', engine: 'claude' }

describe('worker-start honours the request', () => {
  const coordinatorPaneKey = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  let db: OrchestrationDb
  let runtime: QuirkyRuntimeService
  let runId: string

  beforeEach(() => {
    createStructuredWorkerSessionForWorktree.mockClear()
    createExistingWorktreeWorkerTerminal.mockClear()
    sendStructuredWorkerPreamble.mockClear()
    db = new OrchestrationDb(':memory:')
    runtime = new QuirkyRuntimeService()
    runtime.setOrchestrationDb(db)
    runId = db.createRun({
      objective: 'Requested worker mode',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey
    }).id
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? coordinatorPaneKey : `tab_worker:${handle}`
    )
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockReturnValue('runtime_test:worker:1')
    vi.spyOn(runtime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue({
      handle: 'term_coord',
      worktreeId: 'repo::wt',
      status: 'running'
    } as never)
    vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValue({
      id: 'repo::wt',
      repoId: 'repo'
    } as never)
    vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    vi.spyOn(runtime, 'waitForTerminal').mockResolvedValue({
      handle: TERMINAL_HANDLE,
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    vi.spyOn(runtime, 'getTerminalOrchestrationCliCommand').mockReturnValue('quirky')
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: TERMINAL_HANDLE,
      accepted: true,
      bytesWritten: 1
    })
  })

  afterEach(() => {
    db.close()
    vi.restoreAllMocks()
  })

  async function startWorker(overrides: Record<string, unknown> = {}) {
    const task = db.createTask({ spec: 'requested-mode task', runId })
    const method = ORCHESTRATION_METHODS.find(
      (candidate) => candidate.name === 'orchestration.workerStart'
    )!
    const params = method.params!.parse({
      task: task.id,
      from: 'term_coord',
      worktree: 'current',
      agent: 'claude',
      ...overrides
    })
    return (await method.handler(params, { runtime })) as {
      state: string
      mode: { mode: string; preferred: string; reason: string; detail: string }
    }
  }

  function mockWorktreeCreation() {
    vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue({
      id: 'repo::wt',
      repoId: 'repo'
    } as never)
    vi.spyOn(runtime, 'showRepo').mockResolvedValue({ id: 'repo', kind: 'git' } as never)
    vi.spyOn(runtime, 'listTerminals').mockResolvedValue({ terminals: [] } as never)
    return vi.spyOn(runtime, 'createManagedWorktree').mockImplementation(
      async (createArgs) =>
        ({
          worktree: { id: 'repo::child', repoId: 'repo' },
          ...(createArgs.startupAgent
            ? { startupTerminal: { spawned: true, handle: TERMINAL_HANDLE } }
            : {}),
          setupReceipt: {
            hookFound: false,
            startupPolicy: 'start-immediately',
            state: 'not_configured'
          }
        }) as never
    )
  }

  it('starts a structured chat worker when a chat is asked for', async () => {
    const result = await startWorker(CHAT)

    expect(result).toMatchObject({
      state: 'ready',
      mode: { mode: 'structured', preferred: 'structured', reason: 'requested' }
    })
    expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledTimes(1)
    expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    const preamble = sendStructuredWorkerPreamble.mock.calls[0]![0].preamble
    expect(preamble).toContain(
      `Your Quirky session ID is: quirky_session_id:${STRUCTURED_SESSION_ID}`
    )
    expect(preamble).toContain('The coordinator cannot see this chat')
    expect(preamble).toMatch(
      /More supervised work arrives in this chat as a fresh preamble and TASK\s+block/
    )
    expect(preamble).not.toContain('this terminal')
    expect(preamble).not.toMatch(/exit the shell/i)
    expect(runtime.sendTerminalAgentPrompt).not.toHaveBeenCalled()
  })

  it('starts a chat worker from the engine-plus-surface form too', async () => {
    const result = await startWorker({ agent: 'claude', surface: 'chat' })

    expect(result).toMatchObject({ state: 'ready', mode: { mode: 'structured' } })
    expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledTimes(1)
  })

  it('starts a terminal agent worker when no chat is asked for', async () => {
    const result = await startWorker()

    expect(result).toMatchObject({
      state: 'ready',
      mode: { mode: 'terminal', preferred: 'terminal', reason: 'user_default' }
    })
    expect(createExistingWorktreeWorkerTerminal).toHaveBeenCalledTimes(1)
    expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
    const preamble = vi.mocked(runtime.sendTerminalAgentPrompt).mock.calls[0]![1]
    expect(preamble).toContain('The coordinator cannot see this terminal')
    expect(preamble).toContain('Do not exit the shell')
    expect(preamble).toMatch(/return to an idle prompt/)
    expect(preamble).not.toContain('this chat')
    expect(sendStructuredWorkerPreamble).not.toHaveBeenCalled()
  })

  it('refuses a chat worker the host cannot create, starting no terminal worker', async () => {
    vi.mocked(runtime.getStructuredAgentSessionCreateSupport).mockResolvedValue({
      supported: false,
      reason: 'wsl'
    })

    await expect(startWorker(CHAT)).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      message: "Chat can't start here: this workspace runs under WSL."
    })
    expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
  })

  it('starts a terminal worker without reading any setting', async () => {
    vi.spyOn(runtime, 'requireStore').mockImplementation(() => {
      throw new Error('runtime_unavailable')
    })

    const result = await startWorker()

    expect(result).toMatchObject({ state: 'ready', mode: { mode: 'terminal' } })
    expect(createExistingWorktreeWorkerTerminal).toHaveBeenCalledTimes(1)
  })

  it('resolves a chat with no engine from the host settings', async () => {
    const settings = {
      newChatEngine: { agent: 'codex' },
      agentCmdOverrides: {},
      agentDefaultArgs: {},
      agentDefaultEnv: {}
    }
    vi.spyOn(runtime, 'requireStore').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: engine resolution reaches only the private store getSettings reader.
      () => ({ getSettings: () => settings }) as never
    )

    const result = await startWorker({ agent: 'chat' })

    expect(result).toMatchObject({ state: 'ready', mode: { mode: 'structured' } })
    expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'codex' })
    )
  })

  describe('an engine-less chat worker and the model saved beside New chats start on', () => {
    function saveNewChatEngine(newChatEngine: { agent: string; model?: string }): void {
      const settings = {
        newChatEngine,
        agentCmdOverrides: {},
        agentDefaultArgs: {},
        agentDefaultEnv: {}
      }
      vi.spyOn(runtime, 'requireStore').mockImplementation(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: engine resolution reaches only the private store getSettings reader.
        () => ({ getSettings: () => settings }) as never
      )
    }

    it('seeds the saved model into the worker', async () => {
      saveNewChatEngine({ agent: 'codex', model: 'gpt-5.6-sol' })

      await startWorker({ agent: 'chat' })

      expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: 'codex',
          launchPreferences: { model: 'gpt-5.6-sol' }
        })
      )
    })

    it('lets an explicit --model win over the saved one', async () => {
      saveNewChatEngine({ agent: 'codex', model: 'gpt-5.6-sol' })

      await startWorker({ agent: 'chat', model: 'gpt-5.5' })

      expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'codex', launchPreferences: { model: 'gpt-5.5' } })
      )
    })

    it('seeds no model into a worker whose engine --engine names', async () => {
      saveNewChatEngine({ agent: 'codex', model: 'gpt-5.6-sol' })

      await startWorker({ agent: 'chat', engine: 'claude' })

      expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'claude' })
      )
      expect(createStructuredWorkerSessionForWorktree.mock.calls[0]?.[0]).not.toHaveProperty(
        'launchPreferences.model'
      )
    })

    it('seeds no model when the saved engine cannot run', async () => {
      saveNewChatEngine({ agent: 'grok-unknown', model: 'x' })

      await startWorker({ agent: 'chat' })

      expect(createStructuredWorkerSessionForWorktree.mock.calls[0]?.[0]).not.toHaveProperty(
        'launchPreferences.model'
      )
    })
  })

  it('seeds --model and --effort into the structured session instead of downgrading', async () => {
    // These two used to force a PTY worker, which is half of why orchestration never produced a
    // structured chat: choosing a model is the ordinary way to dispatch one.
    const result = await startWorker({ ...CHAT, model: 'opus', effort: 'high' })

    expect(result).toMatchObject({
      state: 'ready',
      mode: { mode: 'structured', preferred: 'structured', reason: 'requested' }
    })
    expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ launchPreferences: { model: 'opus', effort: 'high' } })
    )
  })

  it('creates a new worktree WITHOUT an agent terminal and gives it a structured session', async () => {
    // The other half: `createWorkerWorktree` creates agent-first, so a `--worktree new-child`
    // dispatch could only ever end up a PTY terminal worker.
    const created = mockWorktreeCreation()

    const result = await startWorker({ ...CHAT, worktree: 'new-child', name: 'worker-child' })

    expect(result).toMatchObject({
      state: 'ready',
      mode: { mode: 'structured', preferred: 'structured', reason: 'requested' }
    })
    expect(created).toHaveBeenCalledWith(
      expect.not.objectContaining({ startupAgent: expect.anything() })
    )
    expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'repo::child' })
    )
    expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
  })

  it('still creates the new worktree agent-first when no chat is asked for', async () => {
    const created = mockWorktreeCreation()

    const result = await startWorker({ worktree: 'new-child', name: 'worker-child' })

    expect(result).toMatchObject({ state: 'ready', mode: { mode: 'terminal' } })
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ startupAgent: 'claude' }))
    expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
  })

  it('fails a chat worker in the worktree it just created when the host refuses, naming why', async () => {
    // The host can only answer for a workspace that exists, so a created worktree settles its mode
    // after creation; the refusal fails the start instead of starting a terminal.
    mockWorktreeCreation()
    vi.mocked(runtime.getStructuredAgentSessionCreateSupport).mockResolvedValue({
      supported: false,
      reason: 'wsl'
    })

    const result = await startWorker({ ...CHAT, worktree: 'new-child', name: 'worker-child' })

    expect(result).toMatchObject({
      state: 'failed',
      lastError: "Chat can't start here: this workspace runs under WSL."
    })
    expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
  })

  it('refuses a chat worker for a remote dispatch, which can only be a terminal agent', async () => {
    await expect(
      startWorker({ ...CHAT, on: 'server-1', worktree: 'repo::remote' })
    ).rejects.toThrow("Chat can't start here: this worker runs on a remote execution host.")
    expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
  })

  it('starts a remote dispatch that asks for no chat as the terminal agent it is', async () => {
    const result = await startWorker({ on: 'server-1', worktree: 'repo::remote' })

    expect(result).toMatchObject({
      state: 'ready',
      mode: { mode: 'terminal', preferred: 'terminal', reason: 'user_default' }
    })
    expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
  })

  describe('canonical Pi-Bolt, a direct chat-only worker', () => {
    // A host that supports Pi-Bolt has its plugin agent registered; the outer suite's host
    // answers create-support for it like any other structured agent.
    beforeAll(() => structuredAgentRoster.add(testPluginRegistration(PI_BOLT_AGENT_ID)))
    afterAll(async () => {
      await structuredAgentRoster.remove(PI_BOLT_AGENT_ID)
    })
    beforeEach(() => {
      vi.spyOn(runtime, 'requireStore').mockImplementation(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the chat-provider settings reader is reached.
        () => ({ getSettings: () => ({}) }) as never
      )
    })

    it.each([
      ['--agent pi-bolt', { agent: 'pi-bolt' }],
      ['--agent registered-id', { agent: PI_BOLT_AGENT_ID }],
      ['--agent chat --engine pi-bolt', { agent: 'chat', engine: 'pi-bolt' }],
      ['--agent chat --engine registered-id', { agent: 'chat', engine: PI_BOLT_AGENT_ID }]
    ])('starts a structured Pi-Bolt worker for %s', async (_label, overrides) => {
      const result = await startWorker(overrides)

      expect(result).toMatchObject({
        state: 'ready',
        mode: { mode: 'structured', preferred: 'structured', reason: 'requested' }
      })
      expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ agent: PI_BOLT_AGENT_ID })
      )
      expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
      expect(runtime.sendTerminalAgentPrompt).not.toHaveBeenCalled()
    })

    it('creates a new worktree with no terminal agent recorded and gives it a Pi-Bolt session', async () => {
      const created = mockWorktreeCreation()

      const result = await startWorker({
        agent: 'pi-bolt',
        worktree: 'new-child',
        name: 'worker-child'
      })

      expect(result).toMatchObject({ state: 'ready', mode: { mode: 'structured' } })
      expect(created).toHaveBeenCalledWith(
        expect.not.objectContaining({ startupAgent: expect.anything() })
      )
      expect(created).toHaveBeenCalledWith(
        expect.not.objectContaining({ createdWithAgent: expect.anything() })
      )
      expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ agent: PI_BOLT_AGENT_ID, worktreeId: 'repo::child' })
      )
      expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    })

    it('seeds --model and --effort into the Pi-Bolt session', async () => {
      const result = await startWorker({
        agent: 'pi-bolt',
        model: 'provider/model-x',
        effort: 'high'
      })

      expect(result).toMatchObject({ state: 'ready', mode: { mode: 'structured' } })
      expect(createStructuredWorkerSessionForWorktree).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: PI_BOLT_AGENT_ID,
          launchPreferences: { model: 'provider/model-x', effort: 'high' }
        })
      )
      expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    })

    it('refuses Pi-Bolt when the host cannot create a chat there, starting no terminal', async () => {
      vi.mocked(runtime.getStructuredAgentSessionCreateSupport).mockResolvedValue({
        supported: false,
        reason: 'wsl'
      })

      await expect(startWorker({ agent: 'pi-bolt' })).rejects.toMatchObject({
        code: 'agent_launch_surface_unavailable',
        message: "Chat can't start here: this workspace runs under WSL."
      })
      expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
      expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    })

    it('refuses a remote Pi-Bolt dispatch, which can only be a terminal agent', async () => {
      await expect(
        startWorker({ agent: PI_BOLT_AGENT_ID, on: 'server-1', worktree: 'repo::remote' })
      ).rejects.toThrow("Chat can't start here: this worker runs on a remote execution host.")
      expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
      expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    })

    it('refuses Pi-Bolt reusing a terminal', async () => {
      await expect(startWorker({ agent: 'pi-bolt', terminal: TERMINAL_HANDLE })).rejects.toThrow(
        "Chat can't start here: --terminal reuses a running terminal agent."
      )
      expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
      expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    })

    it.each([
      [
        'its native chat provider is switched off',
        { nativeChatProviders: { [PI_BOLT_AGENT_ID]: false } }
      ],
      ['the chat plugin switch is off', { chatPluginEnabled: false }]
    ])('refuses Pi-Bolt when %s, before creating anything', async (_label, settings) => {
      vi.spyOn(runtime, 'requireStore').mockImplementation(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the chat-provider settings reader is reached.
        () => ({ getSettings: () => settings }) as never
      )

      await expect(startWorker({ agent: 'pi-bolt' })).rejects.toMatchObject({
        code: 'agent_unconfigured',
        message: 'Agent pi-bolt is disabled. Choose an enabled agent.'
      })
      expect(createStructuredWorkerSessionForWorktree).not.toHaveBeenCalled()
      expect(createExistingWorktreeWorkerTerminal).not.toHaveBeenCalled()
    })
  })
})
