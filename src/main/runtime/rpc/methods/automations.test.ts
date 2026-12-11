import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../dispatcher'
import type { RpcRequest } from '../core'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { AUTOMATION_METHODS } from './automations'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'

function makeRequest(method: string, params?: unknown): RpcRequest {
  return { id: 'req-1', authToken: 'tok', method, params }
}

describe('automation RPC methods', () => {
  it('routes automation CRUD and run operations to the runtime server', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      listAutomations: vi.fn().mockReturnValue([{ id: 'auto-1', name: 'Daily review' }]),
      listAutomationsForScope: vi.fn().mockReturnValue({
        automations: [{ id: 'auto-1', name: 'Daily review' }],
        items: [{ automationId: 'auto-1', selector: { kind: 'self' } }]
      }),
      showAutomation: vi.fn().mockReturnValue({ id: 'auto-1', name: 'Daily review' }),
      createAutomation: vi.fn().mockResolvedValue({ id: 'auto-2', name: 'New review' }),
      updateAutomation: vi.fn().mockResolvedValue({ id: 'auto-1', name: 'Paused' }),
      deleteAutomation: vi.fn().mockReturnValue({ removed: true, id: 'auto-1' }),
      runAutomationNow: vi.fn().mockResolvedValue({ id: 'run-1', automationId: 'auto-1' }),
      listAutomationRuns: vi.fn().mockReturnValue([{ id: 'run-1', automationId: 'auto-1' }])
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await dispatcher.dispatch(makeRequest('automation.list'))
    await dispatcher.dispatch(makeRequest('automation.show', { id: 'auto-1' }))
    await dispatcher.dispatch(
      makeRequest('automation.create', {
        name: 'New review',
        prompt: 'Review changes',
        precheck: { command: 'test -f ready', timeoutSeconds: 30 },
        agentId: 'codex',
        runContext: {
          kind: 'workspace-run',
          projectId: 'github:stablyai/orca',
          hostId: 'runtime:gpu',
          projectHostSetupId: 'setup-gpu',
          repoId: 'repo-gpu',
          path: '/srv/quirky'
        },
        sourceContext: {
          kind: 'task-source',
          provider: 'github',
          projectId: 'github:stablyai/orca',
          hostId: 'local',
          projectHostSetupId: 'setup-local',
          repoId: 'repo-local',
          providerIdentity: { provider: 'github', owner: 'stablyai', repo: 'quirky' }
        },
        repo: 'repo-1',
        setupDecision: 'skip',
        reuseSession: true,
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 1
      })
    )
    await dispatcher.dispatch(
      makeRequest('automation.update', {
        id: 'auto-1',
        updates: {
          enabled: false,
          setupDecision: 'run',
          reuseSession: false,
          rrule: '0 9 * * 1-5',
          dtstart: 2
        }
      })
    )
    await dispatcher.dispatch(makeRequest('automation.delete', { id: 'auto-1' }))
    await dispatcher.dispatch(makeRequest('automation.runNow', { id: 'auto-1' }))
    await dispatcher.dispatch(makeRequest('automation.runs', { automationId: 'auto-1' }))

    expect(runtime.listAutomationsForScope).toHaveBeenCalledWith({})
    // A legacy client sends no precondition, so each call forwards an absent expected owner.
    expect(runtime.showAutomation).toHaveBeenCalledWith('auto-1', undefined)
    expect(runtime.createAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New review',
        prompt: 'Review changes',
        precheck: { command: 'test -f ready', timeoutSeconds: 30 },
        agentId: 'codex',
        runContext: expect.objectContaining({ hostId: 'runtime:gpu' }),
        sourceContext: expect.objectContaining({ hostId: 'local' }),
        repo: 'repo-1',
        setupDecision: 'skip',
        reuseSession: true
      })
    )
    expect(runtime.updateAutomation).toHaveBeenCalledWith(
      'auto-1',
      expect.objectContaining({
        enabled: false,
        setupDecision: 'run',
        reuseSession: false,
        rrule: '0 9 * * 1-5'
      }),
      { expectedOwner: undefined, destination: undefined }
    )
    expect(runtime.deleteAutomation).toHaveBeenCalledWith('auto-1', undefined)
    expect(runtime.runAutomationNow).toHaveBeenCalledWith('auto-1', undefined)
    expect(runtime.listAutomationRuns).toHaveBeenCalledWith('auto-1', undefined)
  })

  it('returns a cursor page when the caller requests a bounded run history', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      listAutomationRunsPage: vi.fn().mockReturnValue({
        runs: [{ id: 'run-100', automationId: 'auto-1' }],
        nextCursor: '100'
      })
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await expect(
      dispatcher.dispatch(makeRequest('automation.runs', { automationId: 'auto-1', limit: 100 }))
    ).resolves.toMatchObject({
      ok: true,
      result: { nextCursor: '100' }
    })
    expect(runtime.listAutomationRunsPage).toHaveBeenCalledWith('auto-1', undefined, 100, undefined)
  })

  it('rejects unknown providers and invalid schedules', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      createAutomation: vi.fn()
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await expect(
      dispatcher.dispatch(
        makeRequest('automation.create', {
          name: 'Bad provider',
          prompt: 'Run',
          agentId: 'not-real',
          repo: 'repo-1',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: 1
        })
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

    await expect(
      dispatcher.dispatch(
        makeRequest('automation.create', {
          name: 'Bad schedule',
          prompt: 'Run',
          agentId: 'codex',
          repo: 'repo-1',
          rrule: 'not a schedule',
          dtstart: 1
        })
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
  })

  it('preserves null baseBranch update values through the RPC boundary', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      updateAutomation: vi.fn().mockResolvedValue({ id: 'auto-1', baseBranch: null })
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })

    await dispatcher.dispatch(
      makeRequest('automation.update', {
        id: 'auto-1',
        updates: { baseBranch: null }
      })
    )

    expect(runtime.updateAutomation).toHaveBeenCalledWith(
      'auto-1',
      { baseBranch: null },
      { expectedOwner: undefined, destination: undefined }
    )
  })

  it('requires the observed owner and allows phones to change only the schedule switch', async () => {
    const updateAutomation = vi.fn().mockResolvedValue({ id: 'auto-1', enabled: false })
    const runAutomationNow = vi.fn()
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      updateAutomation,
      runAutomationNow
      // SAFETY: only these members are reachable in these dispatches.
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
    const phone = { clientKind: 'mobile' } as const
    const owner = { selector: { kind: 'self' } }

    await expect(
      dispatcher.dispatch(
        makeRequest('automation.update', {
          id: 'auto-1',
          expectedOwner: owner,
          updates: { enabled: false, prompt: 'Different prompt' }
        }),
        phone
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    await expect(
      dispatcher.dispatch(makeRequest('automation.runNow', { id: 'auto-1' }), phone)
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(updateAutomation).not.toHaveBeenCalled()
    expect(runAutomationNow).not.toHaveBeenCalled()

    await expect(
      dispatcher.dispatch(
        makeRequest('automation.update', {
          id: 'auto-1',
          expectedOwner: owner,
          updates: { enabled: false }
        }),
        phone
      )
    ).resolves.toMatchObject({ ok: true, result: { automation: { enabled: false } } })
    expect(updateAutomation).toHaveBeenCalledWith(
      'auto-1',
      { enabled: false },
      { expectedOwner: owner }
    )
  })

  it.each(['saved chat mode', 'inherited chat mode', 'terminal defaults'] as const)(
    'does not run or enable a restricted automation from a phone: %s',
    async (source) => {
      const runtime = {
        getRuntimeId: () => 'test-runtime',
        showAutomation: () => ({
          id: 'auto-1',
          agentId: 'claude',
          launchSurface: source === 'terminal defaults' ? 'terminal' : 'chat',
          launchOverrides:
            source === 'saved chat mode'
              ? { optionValues: { permissionMode: 'full-access' } }
              : undefined
        }),
        requireStore: () => ({
          getSettings: () =>
            source === 'inherited chat mode'
              ? {
                  agentLaunchDefaults: {
                    claude: { optionValues: { permissionMode: 'full-access' } }
                  }
                }
              : {}
        }),
        updateAutomation: vi.fn().mockResolvedValue({ id: 'auto-1', enabled: true }),
        runAutomationNow: vi.fn().mockResolvedValue({ id: 'run-1' })
        // SAFETY: only these members are reachable in these dispatches.
      } as unknown as QuirkyRuntimeService
      const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
      const phone = { clientKind: 'mobile', pairedDeviceId: 'phone-1' } as const
      const target = { id: 'auto-1', expectedOwner: { selector: { kind: 'self' } } }

      await expect(
        dispatcher.dispatch(makeRequest('automation.runNow', target), phone)
      ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
      await expect(
        dispatcher.dispatch(
          makeRequest('automation.update', { ...target, updates: { enabled: true } }),
          phone
        )
      ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
      expect(runtime.runAutomationNow).not.toHaveBeenCalled()
      expect(runtime.updateAutomation).not.toHaveBeenCalled()
    }
  )

  it('allows phones to run or enable a manual terminal automation', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      showAutomation: () => ({ id: 'auto-1', agentId: 'claude', launchSurface: 'terminal' }),
      requireStore: () => ({ getSettings: () => ({ agentDefaultArgs: { claude: '' } }) }),
      updateAutomation: vi.fn().mockResolvedValue({ id: 'auto-1', enabled: true }),
      runAutomationNow: vi.fn().mockResolvedValue({ id: 'run-1' })
      // SAFETY: only these members are reachable in these dispatches.
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
    const phone = { clientKind: 'mobile', pairedDeviceId: 'phone-1' } as const
    const target = { id: 'auto-1', expectedOwner: { selector: { kind: 'self' } } }

    await expect(
      dispatcher.dispatch(makeRequest('automation.runNow', target), phone)
    ).resolves.toMatchObject({ ok: true, result: { run: { id: 'run-1' } } })
    await expect(
      dispatcher.dispatch(
        makeRequest('automation.update', { ...target, updates: { enabled: true } }),
        phone
      )
    ).resolves.toMatchObject({ ok: true, result: { automation: { enabled: true } } })
  })

  it('requires the owning desktop to attach a setup approval', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      createAutomation: vi.fn().mockResolvedValue({ id: 'auto-1' }),
      updateAutomation: vi.fn().mockResolvedValue({ id: 'auto-1' })
      // SAFETY: these are the only runtime members reached by the requests below.
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
    const approvedSetupHash = 'b'.repeat(64)
    const requests = [
      makeRequest('automation.create', {
        name: 'Review',
        prompt: 'Review',
        agentId: 'claude',
        repo: 'repo-1',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 1,
        setupDecision: 'run',
        approvedSetupHash
      }),
      makeRequest('automation.update', {
        id: 'auto-1',
        updates: { setupDecision: 'run', approvedSetupHash }
      })
    ]
    for (const request of requests) {
      await expect(
        dispatcher.dispatch(request, { clientKind: 'runtime', pairedDeviceId: 'paired' })
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringContaining('desktop that owns') }
      })
      await expect(
        dispatcher.dispatch(request, { caller: DESKTOP_RPC_CALLER })
      ).resolves.toMatchObject({ ok: true })
    }
  })

  it('reserves automation creation and deletion for non-phone clients', async () => {
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      createAutomation: vi.fn().mockResolvedValue({ id: 'auto-1' }),
      deleteAutomation: vi.fn().mockResolvedValue({ id: 'auto-1', removed: true })
      // SAFETY: only these members are reachable in these dispatches.
    } as unknown as QuirkyRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
    const phone = { clientKind: 'mobile', pairedDeviceId: 'phone-1' } as const
    const create = makeRequest('automation.create', {
      name: 'Review',
      prompt: 'Review',
      agentId: 'claude',
      repo: 'repo-1',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1
    })
    const remove = makeRequest('automation.delete', { id: 'auto-1' })
    for (const request of [create, remove]) {
      await expect(dispatcher.dispatch(request, phone)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
    expect(runtime.createAutomation).not.toHaveBeenCalled()
    expect(runtime.deleteAutomation).not.toHaveBeenCalled()
  })
})
