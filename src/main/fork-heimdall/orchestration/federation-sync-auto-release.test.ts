import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_AUTO_RELEASE_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db'
import type { OrchestrationEnvironmentTransport } from '../../runtime/orchestration/environment-transport'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration'
import { createFederationWorkerStartRequest } from '../../runtime/rpc/methods/orchestration/federation/federation-request.test-support'
import { syncFederatedDispatch } from './federation-sync'
import { bindOrchestrationSubmissionPreflight } from './submission-preflight'

const COORDINATOR_PANE = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

describe('Heimdall federation sync worker auto-release', () => {
  let homeDb: OrchestrationDb
  let workerDb: OrchestrationDb
  let homeRuntime: QuirkyRuntimeService
  let workerRuntime: QuirkyRuntimeService
  let workerDispatcher: RpcDispatcher
  let workerCapabilities: string[]
  let acknowledgments: unknown[]

  beforeEach(() => {
    homeDb = new OrchestrationDb(':memory:')
    workerDb = new OrchestrationDb(':memory:')
    workerRuntime = new QuirkyRuntimeService()
    workerRuntime.setOrchestrationDb(workerDb)
    workerDispatcher = new RpcDispatcher({ runtime: workerRuntime, methods: ORCHESTRATION_METHODS })
    workerCapabilities = [...(workerRuntime.getStatus().capabilities ?? [])]
    acknowledgments = []

    const transport: OrchestrationEnvironmentTransport = {
      resolve: () => ({
        environmentId: 'environment_windows',
        name: 'windows',
        peerFingerprint: 'windows_peer_fingerprint'
      }),
      call: async (_selector, method, params, _timeoutMs, envelope) => {
        if (method === 'status.get') {
          return {
            id: 'status',
            ok: true,
            result: { ...workerRuntime.getStatus(), capabilities: workerCapabilities },
            _meta: { runtimeId: workerRuntime.getRuntimeId() }
          }
        }
        if (method === 'orchestration.federationAck') {
          acknowledgments.push(params)
        }
        return await workerDispatcher.dispatch({
          id: `remote_${method}`,
          authToken: 'run-home-device-token',
          method,
          params,
          orchestrationContractVersion: envelope?.orchestrationContractVersion,
          orchestrationRequestId: envelope?.orchestrationRequestId
        })
      }
    }
    homeRuntime = new QuirkyRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    homeRuntime.setOrchestrationDb(homeDb)

    vi.spyOn(homeRuntime, 'getTerminalPaneKey').mockReturnValue(COORDINATOR_PANE)
    vi.spyOn(workerRuntime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
    vi.spyOn(workerRuntime, 'showRepo').mockResolvedValue({
      id: 'windows-repo',
      path: '/repo',
      displayName: 'windows-repo',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'git'
    })
    vi.spyOn(workerRuntime, 'createManagedWorktree').mockResolvedValue({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of Worktree; only the id/repoId fields this suite reads are populated.
      worktree: { id: 'repo::windows-worktree', repoId: 'repo' } as never,
      startupTerminal: { spawned: true, handle: 'term_windows_worker' },
      setupReceipt: {
        requested: 'run',
        hookFound: true,
        startupPolicy: 'start-immediately',
        state: 'running'
      }
    })
    vi.spyOn(workerRuntime, 'listTerminals').mockResolvedValue({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of RuntimeTerminalSummary; only handle/title, which this suite reads, are populated.
      terminals: [{ handle: 'term_windows_worker', title: 'Codex' }] as never,
      totalCount: 1,
      truncated: false
    })
    vi.spyOn(workerRuntime, 'waitForTerminal').mockResolvedValue({
      handle: 'term_windows_worker',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    vi.spyOn(workerRuntime, 'getTerminalPaneKey').mockReturnValue(WORKER_PANE)
    vi.spyOn(workerRuntime, 'getTerminalProcessIncarnation').mockReturnValue(
      'windows_runtime:pty:1'
    )
    vi.spyOn(workerRuntime, 'getTerminalOrchestrationCliCommand').mockReturnValue('quirky')
    vi.spyOn(workerRuntime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_windows_worker',
      accepted: true,
      bytesWritten: 1
    })
  })

  afterEach(() => {
    homeRuntime.stopOrchestrationFederationRelay()
    workerRuntime.stopOrchestrationFederationRelay()
    homeDb.close()
    workerDb.close()
  })

  async function startFederatedWorker(): Promise<{ taskId: string; dispatchId: string }> {
    const run = homeDb.createRun({
      objective: 'Federated auto-release',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE
    })
    const task = homeDb.createTask({ spec: 'Remote work', runId: run.id })
    const home = new RpcDispatcher({ runtime: homeRuntime, methods: ORCHESTRATION_METHODS })
    await home.dispatch(createFederationWorkerStartRequest(task.id))
    homeRuntime.stopOrchestrationFederationRelay()
    const dispatch = homeDb.getDispatchContext(task.id)
    if (!dispatch) {
      throw new Error('Federated fixture did not create a Dispatch')
    }
    return { taskId: task.id, dispatchId: dispatch.id }
  }

  async function queueWorkerReport(
    ids: { taskId: string; dispatchId: string },
    requestId: string
  ): Promise<{ response: Promise<RuntimeRpcResponse<unknown>> }> {
    const response = workerDispatcher.dispatch({
      id: `rpc_${requestId}`,
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: requestId,
      method: 'orchestration.send',
      params: {
        from: 'term_windows_worker',
        subject: 'Remote work complete',
        type: 'worker_done',
        payload: JSON.stringify({ ...ids, outcome: 'succeeded' })
      }
    })
    await vi.waitFor(() =>
      expect(workerDb.listPendingFederationRelay(ids.dispatchId, 'to_home')).toHaveLength(1)
    )
    return { response }
  }

  function makeExecutionHostOlder(): void {
    workerCapabilities = workerCapabilities.filter(
      (capability) => capability !== ORCHESTRATION_WORKER_AUTO_RELEASE_RUNTIME_CAPABILITY
    )
  }

  it('asks the execution host to auto-release when it acknowledges settlements', async () => {
    const ids = await startFederatedWorker()
    const { response } = await queueWorkerReport(ids, 'report')

    await homeRuntime.syncOrchestrationFederatedDispatch(ids.dispatchId)
    await response

    expect(acknowledgments).toEqual([
      expect.objectContaining({ settlements: expect.any(Array), autoRelease: true })
    ])
    expect(workerDb.getLiveWorkerTerminalAutoReleaseAt(ids.dispatchId)).not.toBeNull()
  })

  it('omits auto-release from the acknowledgment when the setting is off', async () => {
    homeDb.workerAutoReleaseEnabled = () => false
    makeExecutionHostOlder()
    const ids = await startFederatedWorker()
    const { response } = await queueWorkerReport(ids, 'report')

    await homeRuntime.syncOrchestrationFederatedDispatch(ids.dispatchId)
    await response

    expect(acknowledgments).toHaveLength(1)
    expect(acknowledgments[0]).toHaveProperty('settlements')
    expect(acknowledgments[0]).not.toHaveProperty('autoRelease')
    expect(homeDb.isFederatedHomeAutoReleaseArmed(ids.dispatchId)).toBe(false)
  })

  it('arms the home deadline for a host that cannot release on its own', async () => {
    makeExecutionHostOlder()
    const ids = await startFederatedWorker()
    const { response } = await queueWorkerReport(ids, 'report')

    await homeRuntime.syncOrchestrationFederatedDispatch(ids.dispatchId)
    await response

    expect(homeDb.isFederatedHomeAutoReleaseArmed(ids.dispatchId)).toBe(true)
  })

  it('completes the sync when arming the home deadline fails', async () => {
    makeExecutionHostOlder()
    const ids = await startFederatedWorker()
    const { response } = await queueWorkerReport(ids, 'report')
    const arm = vi.spyOn(homeDb, 'armFederatedHomeAutoRelease').mockImplementation(() => {
      throw new Error('database is locked')
    })

    await expect(syncFederatedDispatch(homeRuntime, ids.dispatchId)).resolves.toMatchObject({
      imported: 1
    })
    await response

    expect(arm).toHaveBeenCalledWith(ids.dispatchId)
  })

  it('keeps a worker whose rejected report it can still correct', async () => {
    makeExecutionHostOlder()
    const ids = await startFederatedWorker()
    bindOrchestrationSubmissionPreflight(
      homeRuntime,
      vi
        .fn()
        .mockResolvedValueOnce({ status: 'rejected', code: 'rejected', reason: 'Correct it.' })
        .mockResolvedValue({ status: 'accepted' })
    )
    const rejected = await queueWorkerReport(ids, 'rejected_report')

    await homeRuntime.syncOrchestrationFederatedDispatch(ids.dispatchId)
    await expect(rejected.response).resolves.toMatchObject({
      result: { lifecycle: { action: 'rejected' } }
    })

    expect(homeDb.isFederatedHomeAutoReleaseArmed(ids.dispatchId)).toBe(false)
    expect(workerDb.getLiveWorkerTerminalAutoReleaseAt(ids.dispatchId)).toBeNull()
    expect(workerDb.getRemoteDispatchAttachment(ids.dispatchId)?.state).toBe('ready')

    const corrected = await queueWorkerReport(ids, 'corrected_report')
    await homeRuntime.syncOrchestrationFederatedDispatch(ids.dispatchId)
    await corrected.response

    expect(homeDb.isFederatedHomeAutoReleaseArmed(ids.dispatchId)).toBe(true)
    expect(workerDb.getLiveWorkerTerminalAutoReleaseAt(ids.dispatchId)).not.toBeNull()
  })

  it('never arms release after a rejection the worker cannot correct', async () => {
    makeExecutionHostOlder()
    workerCapabilities = workerCapabilities.filter(
      (capability) =>
        capability !== ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY
    )
    const ids = await startFederatedWorker()
    bindOrchestrationSubmissionPreflight(
      homeRuntime,
      vi.fn().mockResolvedValue({ status: 'rejected', code: 'rejected', reason: 'Not valid.' })
    )
    const { response } = await queueWorkerReport(ids, 'rejected_report')

    await syncFederatedDispatch(homeRuntime, ids.dispatchId)
    await response
    expect(homeDb.getWorkerDispatch(ids.dispatchId)?.state).toBe('failed')
    await syncFederatedDispatch(homeRuntime, ids.dispatchId)

    expect(homeDb.isFederatedHomeAutoReleaseArmed(ids.dispatchId)).toBe(false)
  })
})
