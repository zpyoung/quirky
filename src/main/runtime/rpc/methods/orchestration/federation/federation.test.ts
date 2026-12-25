import '../../../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY
} from '../../../../../../shared/protocol-version'
import { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationDb } from '../../../../orchestration/db'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/environment-transport'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { createFederationWorkerStartRequest as startRequest } from './federation-request.test-support'
import { configureFederationWorkerRuntime } from './federation-runtime.test-support'
import { syncFederationBarrier } from './federation-sync-barrier.test-support'
import { dispatchPreambleSendOptions } from '../../../../orchestration/preamble'

describe('orchestration federation', () => {
  const databases: OrchestrationDb[] = []
  let homeDb: OrchestrationDb
  let workerDb: OrchestrationDb
  let homeRuntime: QuirkyRuntimeService
  let workerRuntime: QuirkyRuntimeService
  let homeDispatcher: RpcDispatcher
  let workerDispatcher: RpcDispatcher
  let workerCapabilities: string[]
  let workerPeerFingerprint: string
  let loseNextAckResponse: boolean

  beforeEach(() => {
    homeDb = new OrchestrationDb(':memory:')
    workerDb = new OrchestrationDb(':memory:')
    databases.push(homeDb, workerDb)
    workerRuntime = new QuirkyRuntimeService()
    workerRuntime.setOrchestrationDb(workerDb)
    workerDispatcher = new RpcDispatcher({
      runtime: workerRuntime,
      methods: ORCHESTRATION_METHODS
    })
    workerCapabilities = [...(workerRuntime.getStatus().capabilities ?? [])]
    workerPeerFingerprint = 'linux_peer_fingerprint'
    loseNextAckResponse = false
    const transport: OrchestrationEnvironmentTransport = {
      resolve: () => ({
        environmentId: 'environment_linux',
        name: 'linux',
        peerFingerprint: workerPeerFingerprint,
        pairingRevision: 73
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
        const response = await workerDispatcher.dispatch({
          id: `remote_${method}`,
          authToken: 'run-home-device-token',
          method,
          params,
          orchestrationContractVersion: envelope?.orchestrationContractVersion,
          orchestrationRequestId: envelope?.orchestrationRequestId
        })
        if (method === 'orchestration.federationAck' && loseNextAckResponse) {
          loseNextAckResponse = false
          throw new Error('connection lost after acknowledgment')
        }
        return response
      }
    }
    homeRuntime = new QuirkyRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    homeRuntime.setOrchestrationDb(homeDb)
    homeDispatcher = new RpcDispatcher({
      runtime: homeRuntime,
      methods: ORCHESTRATION_METHODS
    })
    vi.spyOn(homeRuntime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : null
    )
    configureFederationWorkerRuntime(workerRuntime)
  })

  afterEach(() => {
    homeRuntime.stopOrchestrationFederationRelay()
    for (const db of databases.splice(0)) {
      db.close()
    }
  })

  function createHomeTask() {
    const run = homeDb.createRun({
      objective: 'Mac to Linux',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    })
    return homeDb.createTask({ spec: 'Audit Linux behavior', runId: run.id })
  }

  function restartWorkerRuntime(): void {
    workerRuntime = new QuirkyRuntimeService()
    workerRuntime.setOrchestrationDb(workerDb)
    configureFederationWorkerRuntime(workerRuntime)
    workerDispatcher = new RpcDispatcher({
      runtime: workerRuntime,
      methods: ORCHESTRATION_METHODS
    })
    workerCapabilities = [...(workerRuntime.getStatus().capabilities ?? [])]
  }

  it('starts a remote worker while keeping authoritative Task state at home', async () => {
    const task = createHomeTask()

    const response = await homeDispatcher.dispatch(startRequest(task.id))

    expect(response).toMatchObject({
      ok: true,
      result: {
        taskId: task.id,
        state: 'ready',
        server: { environmentId: 'environment_linux', name: 'linux' },
        setup: { requested: 'skip', effective: 'skip', source: 'orchestration_default' },
        mutation: { requestId: 'request_linux_worker' }
      }
    })
    const dispatch = homeDb.getDispatchContext(task.id)!
    expect(homeDb.getTask(task.id)?.status).toBe('dispatched')
    expect(homeDb.getFederatedDispatch(dispatch.id)).toMatchObject({
      environment_id: 'environment_linux',
      environment_name: 'linux',
      peer_fingerprint: 'linux_peer_fingerprint',
      remote_worktree_id: 'repo::linux-worktree',
      remote_terminal_handle: 'term_linux_worker'
    })
    const attachment = workerDb.getRemoteDispatchAttachment(dispatch.id)
    expect(attachment).toMatchObject({
      task_id: task.id,
      protocol_version: 3,
      state: 'ready',
      worktree_id: 'repo::linux-worktree',
      terminal_handle: 'term_linux_worker'
    })
    const fx = JSON.parse(attachment?.effects ?? '[]') as { kind?: string; state?: string }[]
    expect(fx.some((x) => x.kind === 'dispatch_input' && x.state === 'accepted')).toBe(true)
    expect(workerDb.listTasks()).toHaveLength(0)
    const create = vi.mocked(workerRuntime.createManagedWorktree).mock.calls[0]?.[0]
    expect([create.activate, create.runHooks]).toEqual([false, false])
    expect(workerRuntime.sendTerminalAgentPrompt).toHaveBeenCalledWith(
      'term_linux_worker',
      expect.stringContaining(`Your task ID is: ${task.id}`),
      expect.objectContaining(dispatchPreambleSendOptions(expect.any(String)))
    )
  })

  it('carries an explicit worker label as user display-name provenance', async () => {
    const task = createHomeTask()

    await homeDispatcher.dispatch(startRequest(task.id, { displayName: 'Linux release audit' }))

    expect(workerRuntime.createManagedWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'Linux release audit',
        displayNameKind: 'user'
      })
    )
  })

  it('does not report remotely rejected preferences as effective', async () => {
    const task = createHomeTask()

    const response = await homeDispatcher.dispatch(
      startRequest(task.id, { agent: 'zcode', model: 'unsupported-model' })
    )

    expect(response).toMatchObject({
      ok: true,
      result: {
        state: 'failed',
        launch: {
          requested: { agent: 'zcode', model: 'unsupported-model', effort: null },
          effective: null
        }
      }
    })
  })

  it('preserves wait-for-setup gating on the connected worker server', async () => {
    vi.mocked(workerRuntime.createManagedWorktree).mockResolvedValueOnce({
      worktree: { id: 'repo::linux-worktree', repoId: 'repo' },
      startupTerminal: { spawned: true, handle: 'term_linux_worker' },
      setupReceipt: {
        requested: 'run',
        hookFound: true,
        startupPolicy: 'wait-for-setup',
        state: 'running'
      }
    } as never)
    const task = createHomeTask()

    const response = await homeDispatcher.dispatch(startRequest(task.id, { setup: 'run' }))

    expect(response).toMatchObject({
      ok: true,
      result: {
        state: 'ready',
        setup: { startupPolicy: 'wait-for-setup', state: 'succeeded' },
        effects: expect.arrayContaining([
          expect.objectContaining({ kind: 'setup', state: 'succeeded' }),
          expect.objectContaining({ kind: 'dispatch_input', state: 'accepted' })
        ])
      }
    })
    expect(response).toHaveProperty('result.setup.source', 'explicit_request')
    expect(workerRuntime.sendTerminalAgentPrompt).toHaveBeenCalledOnce()
  })

  it('fails before remote task input when wait-for-setup fails', async () => {
    vi.mocked(workerRuntime.createManagedWorktree).mockResolvedValueOnce({
      worktree: { id: 'repo::linux-worktree', repoId: 'repo' },
      startupTerminal: { spawned: true, handle: 'term_linux_worker' },
      setupReceipt: {
        requested: 'run',
        hookFound: true,
        startupPolicy: 'wait-for-setup',
        state: 'running'
      }
    } as never)
    vi.mocked(workerRuntime.waitForTerminal).mockResolvedValueOnce({
      handle: 'term_linux_worker',
      condition: 'tui-idle',
      satisfied: false,
      status: 'exited',
      exitCode: 1
    })
    const task = createHomeTask()

    const response = await homeDispatcher.dispatch(startRequest(task.id, { setup: 'run' }))

    expect(response).toMatchObject({
      ok: true,
      result: {
        state: 'failed',
        failedStage: 'setup_wait',
        setup: { state: 'failed' },
        effects: expect.arrayContaining([
          expect.objectContaining({ kind: 'setup', state: 'failed' })
        ])
      }
    })
    expect(homeDb.getTask(task.id)?.status).toBe('failed')
    expect(workerRuntime.sendTerminalAgentPrompt).not.toHaveBeenCalled()
  })

  it('starts a legacy federation worker through its negotiated protocol', async () => {
    workerCapabilities = workerCapabilities.filter(
      (capability) => capability !== ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY
    )
    const call = vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer')
    const task = createHomeTask()
    const started = await homeDispatcher.dispatch(startRequest(task.id))
    expect(started).toMatchObject({
      ok: true,
      result: { state: 'ready' }
    })
    const dispatch = homeDb.getDispatchContext(task.id)!

    expect(workerDb.getRemoteDispatchAttachment(dispatch.id)).toMatchObject({
      state: 'ready',
      protocol_version: 1
    })
    expect(homeDb.listPendingFederationRelay(dispatch.id, 'to_worker')).toHaveLength(0)
    expect(workerRuntime.createManagedWorktree).toHaveBeenCalledOnce()
    expect(call).toHaveBeenCalledWith(
      'environment_linux',
      'orchestration.federationAttachStart',
      expect.objectContaining({ setup: 'skip', setupSource: 'orchestration_default' }),
      expect.any(Number),
      expect.any(Object),
      expect.any(Object)
    )
    expect(workerRuntime.sendTerminalAgentPrompt).toHaveBeenCalledOnce()
  })

  it('durably relays remote completion into the home Run and acknowledges it', async () => {
    const task = createHomeTask()
    const started = await homeDispatcher.dispatch(startRequest(task.id))
    expect(started.ok).toBe(true)
    const dispatch = homeDb.getDispatchContext(task.id)!

    const sent = await workerDispatcher.dispatch({
      id: 'rpc_worker_done',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'worker_done_request',
      method: 'orchestration.send',
      params: {
        from: 'term_linux_worker',
        subject: 'Linux audit complete',
        body: 'Audited Linux behavior. Found no blocker. Nothing remains.',
        type: 'worker_done',
        payload: JSON.stringify({
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: 'succeeded',
          filesModified: []
        })
      }
    })
    expect(sent).toMatchObject({ ok: true, result: { lifecycle: { action: 'completed' } } })
    expect(homeDb.getTask(task.id)?.status).toBe('completed')

    await syncFederationBarrier(homeRuntime, homeDb)

    expect(homeDb.getTask(task.id)?.status).toBe('completed')
    expect(homeDb.getWorkerDispatch(dispatch.id)?.state).toBe('succeeded')
    expect(homeDb.getRunMailboxHistory(task.run_id, 10)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: expect.stringMatching(/^relay_/),
          type: 'worker_done',
          subject: 'Linux audit complete'
        })
      ])
    )
    expect(
      workerDb.listFederationRelay({
        dispatchId: dispatch.id,
        direction: 'to_home',
        afterSequence: 0
      })[0]
    ).toMatchObject({ acked_at: expect.any(String) })
  })

  it('relays a worker question home and the coordinator answer back', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!
    const ask = workerDispatcher.dispatch({
      id: 'rpc_remote_ask',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'remote_question_request',
      method: 'orchestration.ask',
      params: {
        from: 'term_linux_worker',
        question: 'Should I include slow integration tests?',
        options: 'yes,no',
        timeoutMs: 60_000
      }
    })
    await vi.waitFor(() =>
      expect(
        workerDb.listFederationRelay({
          dispatchId: dispatch.id,
          direction: 'to_home',
          afterSequence: 0
        })
      ).toHaveLength(1)
    )

    await syncFederationBarrier(homeRuntime, homeDb)
    const question = homeDb
      .getRunMailboxHistory(task.run_id, 10)
      .find((message) => message.type === 'question')
    expect(question).toMatchObject({
      body: 'Should I include slow integration tests?'
    })

    const reply = await homeDispatcher.dispatch({
      id: 'rpc_home_reply',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'home_reply_request',
      method: 'orchestration.reply',
      params: {
        id: question!.id,
        body: 'yes',
        from: 'term_coord'
      }
    })
    expect(reply).toMatchObject({ ok: true, result: { question: { status: 'answered' } } })
    await syncFederationBarrier(homeRuntime, homeDb)

    await expect(ask).resolves.toMatchObject({
      ok: true,
      result: {
        answer: 'yes',
        messageId: question!.id,
        timedOut: false
      }
    })
    expect(
      homeDb.listFederationRelay({
        dispatchId: dispatch.id,
        direction: 'to_worker',
        afterSequence: 0
      })[0]
    ).toMatchObject({ acked_at: expect.any(String) })
  })

  it('refuses an answer too large to relay without settling the question', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!
    const asked = await workerDispatcher.dispatch({
      id: 'rpc_remote_ask_oversized',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'remote_question_oversized_request',
      method: 'orchestration.ask',
      params: { from: 'term_linux_worker', question: 'Which spec applies?', timeoutMs: 1 }
    })
    const questionId = (asked as { result: { messageId: string } }).result.messageId
    await syncFederationBarrier(homeRuntime, homeDb)
    const reply = (requestId: string, body: string) =>
      homeDispatcher.dispatch({
        id: `rpc_${requestId}`,
        authToken: 'coordinator-token',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: requestId,
        method: 'orchestration.reply',
        params: { id: questionId, body, from: 'term_coord' }
      })

    await expect(reply('oversized_reply', 'x'.repeat(64 * 1024))).resolves.toMatchObject({
      ok: false,
      error: { code: 'relay_quota_exceeded' }
    })
    expect(homeDb.getQuestion(questionId)?.status).toBe('pending')

    await expect(reply('shorter_reply', 'The short one')).resolves.toMatchObject({
      ok: true,
      result: { duplicate: false, question: { status: 'answered' } }
    })
    expect(
      homeDb.listFederationRelay({
        dispatchId: dispatch.id,
        direction: 'to_worker',
        afterSequence: 0
      })
    ).toHaveLength(1)
    await syncFederationBarrier(homeRuntime, homeDb)
    expect(workerDb.getRemoteQuestion(questionId)).toMatchObject({
      status: 'answered',
      answer_body: 'The short one'
    })
  })

  async function askFromWorker(dispatchId: string) {
    const answer = workerDispatcher.dispatch({
      id: 'rpc_unconfirmed_ask',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'unconfirmed_question_request',
      method: 'orchestration.ask',
      params: { from: 'term_linux_worker', question: 'Proceed?', timeoutMs: 60_000 }
    })
    await vi.waitFor(() =>
      expect(workerDb.listPendingFederationRelay(dispatchId, 'to_home')).toHaveLength(1)
    )
    return { answer }
  }

  async function answerFromCoordinator(runId: string): Promise<void> {
    const question = homeDb
      .getRunMailboxHistory(runId, 10)
      .find((message) => message.type === 'question')
    const reply = await homeDispatcher.dispatch({
      id: 'rpc_unconfirmed_reply',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'unconfirmed_reply_request',
      method: 'orchestration.reply',
      params: { id: question!.id, body: 'yes', from: 'term_coord' }
    })
    expect(reply).toMatchObject({ ok: true, result: { question: { status: 'answered' } } })
  }

  it('answers a worker whose start outlived the home connection once its host is ready', async () => {
    let acceptBrief!: () => void
    let dropConnection!: () => void
    const connectionDropped = new Promise<void>((resolve) => {
      dropConnection = resolve
    })
    vi.mocked(workerRuntime.sendTerminalAgentPrompt).mockImplementationOnce((handle) => {
      dropConnection()
      return new Promise((resolve) => {
        acceptBrief = () => resolve({ handle, accepted: true, bytesWritten: 1 })
      })
    })
    const relay = homeRuntime.callOrchestrationWorkerServer.bind(homeRuntime)
    vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer').mockImplementation(
      async (...args: Parameters<typeof relay>) => {
        const response = relay(...args)
        if (args[1] === 'orchestration.federationAttachStart') {
          await connectionDropped
          throw new Error('connection lost')
        }
        return response
      }
    )
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatchId = homeDb.getDispatchContext(task.id)!.id
    expect(homeDb.getWorkerDispatch(dispatchId)?.state).toBe('start_unknown')

    const { answer } = await askFromWorker(dispatchId)
    await syncFederationBarrier(homeRuntime, homeDb)
    await answerFromCoordinator(task.run_id)

    expect(workerDb.getRemoteDispatchAttachment(dispatchId)?.state).toBe('starting')
    await expect(
      homeRuntime.syncOrchestrationFederatedDispatchAfterCurrent(dispatchId)
    ).resolves.toBeUndefined()
    expect(homeDb.listPendingFederationRelay(dispatchId, 'to_worker')).toHaveLength(1)

    acceptBrief()
    await vi.waitFor(() =>
      expect(workerDb.getRemoteDispatchAttachment(dispatchId)?.state).toBe('ready')
    )
    await syncFederationBarrier(homeRuntime, homeDb)

    expect(homeDb.listPendingFederationRelay(dispatchId, 'to_worker')).toHaveLength(0)
    await expect(answer).resolves.toMatchObject({ ok: true, result: { answer: 'yes' } })
  })

  it('answers a worker whose own host could not confirm its start', async () => {
    vi.mocked(workerRuntime.sendTerminalAgentPrompt).mockRejectedValueOnce(
      new Error('connection lost')
    )
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatchId = homeDb.getDispatchContext(task.id)!.id
    expect(homeDb.getWorkerDispatch(dispatchId)?.state).toBe('start_unknown')
    expect(workerDb.getRemoteDispatchAttachment(dispatchId)?.state).toBe('start_unknown')

    const { answer } = await askFromWorker(dispatchId)
    await syncFederationBarrier(homeRuntime, homeDb)
    await answerFromCoordinator(task.run_id)
    await syncFederationBarrier(homeRuntime, homeDb)

    expect(homeDb.listPendingFederationRelay(dispatchId, 'to_worker')).toHaveLength(0)
    await expect(answer).resolves.toMatchObject({ ok: true, result: { answer: 'yes' } })
  })

  it('keeps a timed-out remote question resumable', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const timedOut = await workerDispatcher.dispatch({
      id: 'rpc_remote_ask_timeout',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'remote_question_timeout_request',
      method: 'orchestration.ask',
      params: {
        from: 'term_linux_worker',
        question: 'Resume this later?',
        timeoutMs: 1
      }
    })
    expect(timedOut).toMatchObject({
      ok: true,
      result: { timedOut: true, messageId: expect.stringMatching(/^relay_/) }
    })
    const questionId = (timedOut as { result: { messageId: string } }).result.messageId

    await syncFederationBarrier(homeRuntime, homeDb)
    const lateReply = await homeDispatcher.dispatch({
      id: 'rpc_home_late_reply',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'home_late_reply_request',
      method: 'orchestration.reply',
      params: { id: questionId, body: 'yes', from: 'term_coord' }
    })
    // A rejected reply enqueues no relay, which would only surface as the resume timing out.
    expect(lateReply).toMatchObject({ ok: true, result: { question: { status: 'answered' } } })
    restartWorkerRuntime()
    const resumed = workerDispatcher.dispatch({
      id: 'rpc_remote_ask_resume',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'remote_question_resume_request',
      method: 'orchestration.ask',
      params: { from: 'term_linux_worker', resume: questionId, timeoutMs: 5_000 }
    })
    await syncFederationBarrier(homeRuntime, homeDb)

    await expect(resumed).resolves.toMatchObject({
      ok: true,
      result: { answer: 'yes', messageId: questionId, timedOut: false }
    })
  })

  it('retries a lost relay acknowledgment without duplicating the home message', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    homeRuntime.stopOrchestrationFederationRelay()
    await workerDispatcher.dispatch({
      id: 'rpc_remote_status',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'remote_status_request',
      method: 'orchestration.send',
      params: {
        from: 'term_linux_worker',
        subject: 'Checkpoint',
        body: 'One durable update',
        type: 'status'
      }
    })
    loseNextAckResponse = true
    const remoteCall = vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer')

    await expect(syncFederationBarrier(homeRuntime, homeDb)).resolves.toBeUndefined()
    await syncFederationBarrier(homeRuntime, homeDb)

    expect(
      homeDb
        .getRunMailboxHistory(task.run_id, 10)
        .filter((message) => message.subject === 'Checkpoint')
    ).toHaveLength(1)
    const acknowledgments = remoteCall.mock.calls.filter(
      ([, method]) => method === 'orchestration.federationAck'
    )
    expect(acknowledgments).toHaveLength(2)
  })

  it('rejects a reordered relay gap, then converges without loss or duplication', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!

    expect(() =>
      homeDb.importFederatedRelayItem({
        dispatchId: dispatch.id,
        sequence: 2,
        message: {
          id: 'relay_gap',
          runId: task.run_id,
          from: `dispatch:${dispatch.id}`,
          to: `run:${task.run_id}`,
          subject: 'Gap',
          body: 'Out of order',
          type: 'status',
          priority: 'normal'
        },
        lifecycle: { kind: 'none' }
      })
    ).toThrow(/not contiguous/)
    expect(homeDb.getMessageById('relay_gap')).toBeUndefined()
    expect(homeDb.getFederatedDispatch(dispatch.id)?.to_home_imported_sequence).toBe(0)

    homeDb.importFederatedRelayItem({
      dispatchId: dispatch.id,
      sequence: 1,
      message: {
        id: 'relay_first',
        runId: task.run_id,
        from: `dispatch:${dispatch.id}`,
        to: `run:${task.run_id}`,
        subject: 'First',
        body: 'Arrived after the gap was rejected',
        type: 'status',
        priority: 'normal'
      },
      lifecycle: { kind: 'none' }
    })
    const recovered = homeDb.importFederatedRelayItem({
      dispatchId: dispatch.id,
      sequence: 2,
      message: {
        id: 'relay_gap',
        runId: task.run_id,
        from: `dispatch:${dispatch.id}`,
        to: `run:${task.run_id}`,
        subject: 'Gap',
        body: 'Out of order',
        type: 'status',
        priority: 'normal'
      },
      lifecycle: { kind: 'none' }
    })
    const duplicate = homeDb.importFederatedRelayItem({
      dispatchId: dispatch.id,
      sequence: 2,
      message: {
        id: 'relay_gap',
        runId: task.run_id,
        from: `dispatch:${dispatch.id}`,
        to: `run:${task.run_id}`,
        subject: 'Gap',
        body: 'Out of order',
        type: 'status',
        priority: 'normal'
      },
      lifecycle: { kind: 'none' }
    })

    expect(recovered.duplicate).toBe(false)
    expect(duplicate.duplicate).toBe(true)
    expect(homeDb.getFederatedDispatch(dispatch.id)?.to_home_imported_sequence).toBe(2)
    expect(
      homeDb
        .getRunMailboxHistory(task.run_id, 10)
        .filter((message) => ['relay_first', 'relay_gap'].includes(message.id))
    ).toHaveLength(2)
  })

  it('restarts relay polling when a federated worker is shown', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!
    homeRuntime.stopOrchestrationFederationRelay()
    await workerDispatcher.dispatch({
      id: 'rpc_restart_status',
      authToken: 'worker-local-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'restart_status_request',
      method: 'orchestration.send',
      params: {
        from: 'term_linux_worker',
        subject: 'After home restart',
        body: 'Relay me after worker-show',
        type: 'status'
      }
    })

    await homeDispatcher.dispatch({
      id: 'rpc_restart_show',
      authToken: 'coordinator-token',
      method: 'orchestration.workerShow',
      params: { dispatch: dispatch.id }
    })

    await vi.waitFor(() =>
      expect(
        homeDb
          .getRunMailboxHistory(task.run_id, 10)
          .some((message) => message.subject === 'After home restart')
      ).toBe(true)
    )
  })

  it('treats a worker runtime ID change as an epoch, not a new server', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    await syncFederationBarrier(homeRuntime, homeDb)
    vi.spyOn(homeRuntime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    const dispatch = homeDb.getDispatchContext(task.id)!
    const oldEpoch = homeDb.getFederatedDispatch(dispatch.id)?.remote_runtime_epoch
    homeRuntime.stopOrchestrationFederationRelay()
    restartWorkerRuntime()

    const shown = await homeDispatcher.dispatch({
      id: 'rpc_worker_restart_show',
      authToken: 'coordinator-token',
      method: 'orchestration.workerShow',
      params: { dispatch: dispatch.id }
    })
    expect(shown).toMatchObject({
      ok: true,
      result: {
        observation: { status: 'live', exactWorker: true },
        // The execution host answered; the push-fed status snapshot only covers local panes,
        // so this projection used to contradict the observation printed beside it.
        projection: {
          host: { kind: 'remote', id: 'environment_linux' },
          liveness: { verdict: 'live', source: 'execution_host' },
          nextAction: { kind: 'none', argv: [] }
        }
      }
    })
    expect(homeDb.getFederatedDispatch(dispatch.id)?.remote_runtime_epoch).not.toBe(oldEpoch)
    expect(homeDb.getFederatedDispatch(dispatch.id)?.peer_fingerprint).toBe(
      'linux_peer_fingerprint'
    )
  })

  it('stops only the exact remote agent terminal', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!

    const stopped = await homeDispatcher.dispatch({
      id: 'rpc_remote_stop',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'request_remote_stop',
      method: 'orchestration.workerStop',
      params: { dispatch: dispatch.id }
    })

    expect(stopped).toMatchObject({
      ok: true,
      result: { state: 'stopped', processAction: 'closed_agent_terminal' }
    })
    expect(workerRuntime.closeTerminal).toHaveBeenCalledTimes(1)
    expect(workerRuntime.closeTerminal).toHaveBeenCalledWith('term_linux_worker')
    expect(homeDb.getTask(task.id)?.status).toBe('blocked')

    vi.mocked(workerRuntime.showTerminal).mockResolvedValue({
      handle: 'term_linux_worker',
      worktreeId: 'repo::linux-worktree',
      connected: false,
      writable: false
    } as never)
    vi.mocked(workerRuntime.getTerminalLivenessVerdict).mockReturnValue({ status: 'exited' })
    const shown = await homeDispatcher.dispatch({
      id: 'rpc_remote_show_after_stop',
      authToken: 'coordinator-token',
      method: 'orchestration.workerShow',
      params: { dispatch: dispatch.id }
    })
    expect(shown).toMatchObject({
      ok: true,
      result: { observation: { status: 'exited', exactWorker: true } }
    })
  })

  it('rejects a re-paired server before show or stop effects', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!
    workerPeerFingerprint = 'replacement_linux_peer'

    const shown = await homeDispatcher.dispatch({
      id: 'rpc_changed_peer_show',
      authToken: 'coordinator-token',
      method: 'orchestration.workerShow',
      params: { dispatch: dispatch.id }
    })
    const stopped = await homeDispatcher.dispatch({
      id: 'rpc_changed_peer_stop',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'request_changed_peer_stop',
      method: 'orchestration.workerStop',
      params: { dispatch: dispatch.id }
    })

    expect(shown).toMatchObject({ ok: false, error: { code: 'peer_changed' } })
    expect(stopped).toMatchObject({ ok: false, error: { code: 'peer_changed' } })
    expect(homeDb.getWorkerDispatch(dispatch.id)?.state).toBe('ready')
    expect(workerRuntime.closeTerminal).not.toHaveBeenCalled()
  })

  it('coalesces overlapping relay polls for the same Dispatch', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    await homeRuntime.syncOrchestrationFederation()
    homeRuntime.stopOrchestrationFederationRelay()

    let releasePull!: () => void
    const blockedPull = new Promise<void>((resolve) => {
      releasePull = resolve
    })
    let pullCount = 0
    vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_selector, method) => {
        if (method === 'status.get') {
          return { runtimeId: workerRuntime.getRuntimeId(), capabilities: workerCapabilities }
        }
        if (method !== 'orchestration.federationPull') {
          throw new Error(`Unexpected relay method ${method}`)
        }
        pullCount += 1
        await blockedPull
        return { runtimeEpoch: workerRuntime.getRuntimeId(), items: [] }
      }
    )

    const first = homeRuntime.syncOrchestrationFederation()
    const second = homeRuntime.syncOrchestrationFederation()
    await vi.waitFor(() => expect(pullCount).toBe(1))
    releasePull()
    await Promise.all([first, second])

    expect(pullCount).toBe(1)
  })

  it('warns once while a federated Dispatch remains unreachable', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    await homeRuntime.syncOrchestrationFederation()
    homeRuntime.stopOrchestrationFederationRelay()
    vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer').mockRejectedValue(
      new Error('worker server offline')
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await homeRuntime.syncOrchestrationFederation()
    await homeRuntime.syncOrchestrationFederation()

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Federation sync failed'),
      expect.any(Error)
    )
    warn.mockRestore()
  })

  it('returns stop_unknown when the worker server disconnects after the home fence', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!
    const relay = homeRuntime.callOrchestrationWorkerServer.bind(homeRuntime)
    vi.spyOn(homeRuntime, 'callOrchestrationWorkerServer').mockImplementation(
      (...args: Parameters<typeof relay>) => {
        if (args[1] === 'orchestration.federationStop') {
          expect(homeDb.getWorkerDispatch(dispatch.id)?.state).toBe('stopping')
          return Promise.reject(new Error('connection lost'))
        }
        return relay(...args)
      }
    )

    const stopped = await homeDispatcher.dispatch({
      id: 'rpc_disconnected_stop',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'request_disconnected_stop',
      method: 'orchestration.workerStop',
      params: { dispatch: dispatch.id }
    })

    expect(stopped).toMatchObject({
      ok: true,
      result: { state: 'stop_unknown', processAction: 'unknown' }
    })
    expect(homeDb.getTask(task.id)?.status).toBe('blocked')
    expect(workerRuntime.closeTerminal).not.toHaveBeenCalled()
  })

  it('never reads or closes a same-looking replacement process', async () => {
    const task = createHomeTask()
    await homeDispatcher.dispatch(startRequest(task.id))
    const dispatch = homeDb.getDispatchContext(task.id)!
    vi.mocked(workerRuntime.getTerminalProcessIncarnation).mockReturnValue(
      'linux_runtime:pty:replacement'
    )

    const read = await homeDispatcher.dispatch({
      id: 'rpc_replacement_read',
      authToken: 'coordinator-token',
      method: 'orchestration.workerRead',
      params: { dispatch: dispatch.id }
    })
    const stopped = await homeDispatcher.dispatch({
      id: 'rpc_replacement_stop',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'request_replacement_stop',
      method: 'orchestration.workerStop',
      params: { dispatch: dispatch.id }
    })

    expect(read).toMatchObject({
      ok: false,
      error: { code: 'worker_identity_changed' }
    })
    expect(stopped).toMatchObject({
      ok: true,
      result: { state: 'stop_unknown', processAction: 'none' }
    })
    expect(workerRuntime.closeTerminal).not.toHaveBeenCalled()
  })
})
