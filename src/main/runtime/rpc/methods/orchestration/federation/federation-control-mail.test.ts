import '../../../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/protocol-version'
import type { RuntimeRpcResponse } from '../../../../../../shared/runtime-rpc-envelope'
import { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationDb } from '../../../../orchestration/db'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/environment-transport'
import type { RpcRequest } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { fingerprintAuthenticatedPairingCredential } from '../../../../device-principal'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { syncFederationBarrier } from './federation-sync-barrier.test-support'

describe('orchestration federation control mail', () => {
  const homeToken = 'run-home-device-token'
  const homeFingerprint = fingerprintAuthenticatedPairingCredential(homeToken)
  const workerToken = 'worker-local-token'
  const workerPeerFingerprint = 'worker-peer'
  const coordinatorPaneKey = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const workerPaneKey = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const processIncarnation = 'worker-runtime:pty:1'
  let homeDb: OrchestrationDb
  let workerDb: OrchestrationDb
  let homeRuntime: QuirkyRuntimeService
  let workerRuntime: QuirkyRuntimeService
  let homeDispatcher: RpcDispatcher
  let workerDispatcher: RpcDispatcher
  let dispatchId: string
  let runId: string

  beforeEach(() => {
    workerDb = new OrchestrationDb(':memory:')
    workerRuntime = new QuirkyRuntimeService()
    workerRuntime.setOrchestrationDb(workerDb)
    vi.spyOn(workerRuntime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_worker' ? workerPaneKey : null
    )
    vi.spyOn(workerRuntime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle === 'term_worker' ? processIncarnation : null
    )
    workerDispatcher = new RpcDispatcher({
      runtime: workerRuntime,
      methods: ORCHESTRATION_METHODS
    })

    const transport: OrchestrationEnvironmentTransport = {
      resolve: () => ({
        environmentId: 'environment_worker',
        name: 'worker',
        peerFingerprint: workerPeerFingerprint
      }),
      call: async (_selector, method, params, _timeoutMs, envelope) => {
        if (method === 'status.get') {
          return {
            id: 'status',
            ok: true,
            result: workerRuntime.getStatus(),
            _meta: { runtimeId: workerRuntime.getRuntimeId() }
          }
        }
        const response = (await workerDispatcher.dispatch(
          {
            id: `remote_${method}`,
            authToken: homeToken,
            method,
            params,
            orchestrationContractVersion: envelope?.orchestrationContractVersion,
            orchestrationRequestId: envelope?.orchestrationRequestId
          },
          { authenticatedCallerFingerprint: homeFingerprint }
        )) as RuntimeRpcResponse<unknown>
        return response
      }
    }
    homeDb = new OrchestrationDb(':memory:')
    homeRuntime = new QuirkyRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    homeRuntime.setOrchestrationDb(homeDb)
    vi.spyOn(homeRuntime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? coordinatorPaneKey : null
    )
    homeDispatcher = new RpcDispatcher({
      runtime: homeRuntime,
      methods: ORCHESTRATION_METHODS
    })

    const run = homeDb.createRun({
      objective: 'Federated control mail',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey
    })
    runId = run.id
    const task = homeDb.createTask({ spec: 'Wait for coordinator guidance', runId })
    const started = homeDb.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      federation: {
        environmentId: 'environment_worker',
        environmentName: 'worker',
        peerFingerprint: workerPeerFingerprint,
        protocolVersion: 2
      }
    })
    dispatchId = started.dispatch.id
    homeDb.markWorkerDispatchReady(dispatchId)

    workerDb.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId,
      taskId: task.id,
      homePeerFingerprint: homeFingerprint,
      protocolVersion: 2,
      runtimeEpoch: workerRuntime.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: homeFingerprint,
        requestId: 'attach-worker',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach-worker-payload'
      }
    })
    workerDb.prepareRemoteAttachmentAuthority({
      dispatchId,
      paneKey: workerPaneKey,
      processIncarnation,
      worktreeId: 'repo::worker',
      terminalHandle: 'term_worker',
      setupState: 'not_applicable',
      effects: []
    })
    workerDb.markRemoteAttachmentReady(dispatchId)
  })

  afterEach(() => {
    vi.useRealTimers()
    homeRuntime.stopOrchestrationFederationRelay()
    homeDb.close()
    workerDb.close()
  })

  it('routes an exact Dispatch message through the durable relay', async () => {
    vi.spyOn(homeRuntime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    const sent = await homeDispatcher.dispatch({
      id: 'send-control',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'send-control-request',
      method: 'orchestration.send',
      params: {
        from: 'term_coord',
        to: `dispatch:${dispatchId}`,
        subject: 'Continue',
        body: 'Run the focused follow-up.',
        type: 'status'
      }
    })

    expect(sent).toMatchObject({
      ok: true,
      result: { relay: { dispatchId, accepted: true } }
    })
    expect(homeDb.listPendingFederationRelay(dispatchId, 'to_worker')).toHaveLength(1)

    await syncFederationBarrier(homeRuntime, homeDb)
    const checked = await workerDispatcher.dispatch(checkRequest('check-imported'))

    expect(checked).toMatchObject({
      ok: true,
      result: {
        dispatchId,
        count: 1,
        messages: [
          {
            to_handle: `dispatch:${dispatchId}`,
            subject: 'Continue',
            body: 'Run the focused follow-up.'
          }
        ]
      }
    })
    expect(homeDb.listPendingFederationRelay(dispatchId, 'to_worker')).toHaveLength(0)
  })

  it('wakes a remote worker waiter when control mail imports', async () => {
    const waiting = workerDispatcher.dispatch(checkRequest('wait-for-control', true))
    await Promise.resolve()

    const imported = await dispatchImport(importRequest('import-control', 1, 'relay-control'))

    expect(imported).toMatchObject({
      ok: true,
      result: { acknowledgedThrough: 1, imported: 1 }
    })
    await expect(waiting).resolves.toMatchObject({
      ok: true,
      result: {
        dispatchId,
        count: 1,
        messages: [{ id: 'relay-control', subject: 'Continue' }]
      }
    })
  })

  it('accepts a repeated import after a lost acknowledgment without duplicating mail', async () => {
    const first = await dispatchImport(importRequest('first-import', 1, 'relay-control'))
    const repeated = await dispatchImport(
      importRequest('repeated-import', 1, 'different-message-id')
    )

    expect(first).toMatchObject({ ok: true, result: { imported: 1 } })
    expect(repeated).toMatchObject({ ok: true, result: { imported: 0 } })
    expect(workerDb.getUnreadMessages(`dispatch:${dispatchId}`)).toHaveLength(1)
  })

  it('does not deliver pending control mail after worker completion', async () => {
    vi.spyOn(homeRuntime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    await homeDispatcher.dispatch({
      id: 'send-stale-control',
      authToken: 'coordinator-token',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'send-stale-control-request',
      method: 'orchestration.send',
      params: {
        from: 'term_coord',
        to: `dispatch:${dispatchId}`,
        subject: 'Stale follow-up',
        body: 'This must not arrive after completion.',
        type: 'status'
      }
    })
    const waiting = workerDispatcher.dispatch(checkRequest('wait-before-completion', true, 30))
    await Promise.resolve()

    const taskId = homeDb.getDispatchContextById(dispatchId)!.task_id
    workerDb.enqueueFederationRelay({
      dispatchId,
      direction: 'to_home',
      kind: 'worker_done',
      payload: JSON.stringify({
        from: `dispatch:${dispatchId}`,
        subject: 'Done',
        body: 'Completed before the follow-up arrived.',
        type: 'worker_done',
        priority: 'normal',
        threadId: null,
        payload: JSON.stringify({
          taskId,
          dispatchId,
          outcome: 'succeeded',
          filesModified: []
        })
      }),
      settleRemoteOutcome: 'succeeded'
    })

    await syncFederationBarrier(homeRuntime, homeDb)

    expect(homeDb.getWorkerDispatch(dispatchId)?.state).toBe('succeeded')
    expect(workerDb.getUnreadMessages(`dispatch:${dispatchId}`)).toHaveLength(0)
    expect(homeDb.listPendingFederationRelay(dispatchId, 'to_worker')).toHaveLength(1)
    await expect(
      dispatchImport(importRequest('late-direct-import', 1, 'late-control'))
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'dispatch_inactive' }
    })
    await expect(waiting).resolves.toMatchObject({
      ok: true,
      result: { count: 0 }
    })
  })

  it('wakes only matching filtered waiters and consumes the oldest full batch once', async () => {
    vi.useFakeTimers()
    await dispatchImport(importRequest('import-question', 1, 'relay-question', 'question'))

    const escalationWaiter = workerDispatcher.dispatch(
      checkRequest('wait-escalation', true, 1_000, 'escalation')
    )
    const statusWaiter = workerDispatcher.dispatch(checkRequest('wait-status', true, 30, 'status'))
    await waitForDispatchWaiterCount(2)

    await dispatchImport(importRequest('import-escalation', 2, 'relay-escalation', 'escalation'))

    await expect(escalationWaiter).resolves.toMatchObject({
      ok: true,
      result: {
        count: 2,
        deliveryAcknowledged: true,
        messages: [
          { id: 'relay-question', type: 'question' },
          { id: 'relay-escalation', type: 'escalation' }
        ]
      }
    })
    await waitForDispatchWaiterCount(1)
    await vi.advanceTimersByTimeAsync(30)
    await expect(statusWaiter).resolves.toMatchObject({
      ok: true,
      result: { count: 0, timedOut: true }
    })
    expect(workerDb.getUnreadMessages(`dispatch:${dispatchId}`)).toEqual([])
  })

  it('relays a reply to a remote worker escalation back to that worker', async () => {
    const escalation = await escalateFromWorker()

    const replied = await homeDispatcher.dispatch(
      replyRequest('reply-escalation', escalation.id, 'term_coord')
    )
    await syncFederationBarrier(homeRuntime, homeDb)

    const delivered = workerDb.getUnreadMessages(`dispatch:${dispatchId}`)
    expect(delivered).toMatchObject([
      { subject: 'Re: Blocked', body: 'Use the fallback.', thread_id: escalation.id }
    ])
    expect(replied).toMatchObject({ ok: true, result: { message: { id: delivered[0].id } } })
    expect(homeDb.getMessageById(escalation.id)?.read).toBe(1)
  })

  it.each([
    {
      worker: 'has settled',
      code: 'dispatch_inactive',
      arrange: () => {
        const taskId = homeDb.getDispatchContextById(dispatchId)!.task_id
        homeDb.settleWorkerReport({ taskId, dispatchId, outcome: 'succeeded', result: 'done' })
      }
    },
    {
      worker: 'predates control mail',
      code: 'capability_unsupported',
      arrange: () =>
        homeDb.db
          .prepare('UPDATE federated_dispatches SET protocol_version = 1 WHERE dispatch_id = ?')
          .run(dispatchId)
    }
  ])('refuses a reply when the remote worker $worker', async ({ code, arrange }) => {
    const escalation = await escalateFromWorker()
    arrange()

    await expect(
      homeDispatcher.dispatch(replyRequest('refused-reply', escalation.id, 'term_coord'))
    ).resolves.toMatchObject({ ok: false, error: { code } })
    expect(homeDb.getMessageById(escalation.id)?.read).toBe(0)
  })

  it('relays a remote worker reply to its Run home, but not one to its own helper', async () => {
    vi.spyOn(homeRuntime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    await dispatchImport(importRequest('import-control', 1, 'relay-control'))
    const ownRun = workerDb.createRun({
      objective: 'Nested work',
      coordinatorHandle: 'term_worker',
      coordinatorPaneKey: workerPaneKey
    })
    const helperMail = workerDb.insertMessage({
      from: 'term_helper',
      to: `run:${ownRun.id}`,
      runId: ownRun.id,
      subject: 'Helper update'
    })

    const toHelper = await workerDispatcher.dispatch(
      replyRequest('reply-helper', helperMail.id, 'term_worker')
    )
    const toHome = await workerDispatcher.dispatch(
      replyRequest('reply-home', 'relay-control', 'term_worker')
    )
    await syncFederationBarrier(homeRuntime, homeDb)

    expect(toHelper).toMatchObject({ ok: true, result: { message: { to_handle: 'term_helper' } } })
    const received = homeDb.getRunMailboxHistory(runId, 10)
    expect(received).toMatchObject([
      {
        from_handle: `dispatch:${dispatchId}`,
        subject: 'Re: Continue',
        body: 'Use the fallback.',
        thread_id: 'relay-control'
      }
    ])
    expect(toHome).toMatchObject({ ok: true, result: { message: { id: received[0].id } } })
  })

  async function escalateFromWorker() {
    vi.spyOn(homeRuntime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    await workerDispatcher.dispatch({
      id: 'worker-escalation',
      authToken: workerToken,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'worker-escalation-request',
      method: 'orchestration.send',
      params: { from: 'term_worker', subject: 'Blocked', body: 'Which path?', type: 'escalation' }
    })
    await syncFederationBarrier(homeRuntime, homeDb)
    const [escalation] = homeDb.getRunMailboxHistory(runId, 10)
    expect(escalation).toMatchObject({ type: 'escalation', read: 0 })
    return escalation
  }

  function replyRequest(id: string, messageId: string, from: string): RpcRequest {
    return {
      id,
      authToken: from === 'term_coord' ? 'coordinator-token' : workerToken,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: `${id}-request`,
      method: 'orchestration.reply',
      params: { id: messageId, body: 'Use the fallback.', from }
    }
  }

  function checkRequest(id: string, wait = false, timeoutMs = 5_000, types?: string): RpcRequest {
    return {
      id,
      authToken: workerToken,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      method: 'orchestration.check',
      params: {
        terminal: 'term_worker',
        wait,
        timeoutMs,
        types
      }
    }
  }

  function importRequest(
    id: string,
    sequence: number,
    messageId: string,
    type = 'status'
  ): RpcRequest {
    return {
      id,
      authToken: homeToken,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      method: 'orchestration.federationImport',
      params: {
        dispatchId,
        items: [
          {
            dispatch_id: dispatchId,
            direction: 'to_worker',
            sequence,
            message_id: messageId,
            kind: 'control_message',
            payload: JSON.stringify({
              from: `run:${runId}`,
              subject: 'Continue',
              body: 'Run the focused follow-up.',
              type,
              priority: 'normal',
              threadId: null,
              payload: null
            })
          }
        ]
      }
    }
  }

  function dispatchImport(request: RpcRequest) {
    return workerDispatcher.dispatch(request, {
      authenticatedCallerFingerprint: homeFingerprint
    })
  }

  async function waitForDispatchWaiterCount(expected: number): Promise<void> {
    const internals = workerRuntime as unknown as {
      messageWaitersByHandle: Map<string, Set<unknown>>
    }
    const address = `dispatch:${dispatchId}`
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (internals.messageWaitersByHandle.get(address)?.size === expected) {
        return
      }
      await Promise.resolve()
    }
    expect(internals.messageWaitersByHandle.get(address)?.size).toBe(expected)
  }
})
