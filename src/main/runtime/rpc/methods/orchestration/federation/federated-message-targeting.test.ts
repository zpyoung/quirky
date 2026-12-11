import '../../../unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/protocol-version'
import { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationDb } from '../../../../orchestration/db'
import type { RpcRequest } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../../orchestration'

describe('orchestration federated message targeting', () => {
  let db: OrchestrationDb | undefined
  let runtime: QuirkyRuntimeService | undefined

  afterEach(() => {
    runtime?.stopOrchestrationFederationRelay()
    db?.close()
  })

  it('rejects foreign targets and relays exact home messages and replies', async () => {
    db = new OrchestrationDb(':memory:')
    runtime = new QuirkyRuntimeService()
    runtime.setOrchestrationDb(db)
    const paneKey = 'tab_worker:leaf_worker'
    const processIncarnation = 'worker_epoch:pty:1'
    const dispatchId = 'ctx_remote_targeting'
    vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(paneKey)
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockReturnValue(processIncarnation)
    db.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId,
      taskId: 'task_remote_targeting',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: runtime.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_request',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_payload'
      }
    })
    db.prepareRemoteAttachmentAuthority({
      dispatchId,
      paneKey,
      processIncarnation,
      worktreeId: 'repo::remote-worktree',
      terminalHandle: 'term_remote_worker',
      setupState: 'not_applicable',
      effects: []
    })
    db.markRemoteAttachmentReady(dispatchId)
    const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    const requests: RpcRequest[] = [
      request('send_to', 'orchestration.send', {
        from: 'term_remote_worker',
        to: 'run:explicit',
        subject: 'Wrong explicit target'
      }),
      request('send_run', 'orchestration.send', {
        from: 'term_remote_worker',
        run: 'run_explicit',
        subject: 'Wrong explicit Run'
      }),
      request('ask_to', 'orchestration.ask', {
        from: 'term_remote_worker',
        to: 'run:explicit',
        question: 'Wrong explicit target?'
      }),
      request('ask_run', 'orchestration.ask', {
        from: 'term_remote_worker',
        run: 'run_explicit',
        question: 'Wrong explicit Run?'
      })
    ]

    for (const item of requests) {
      await expect(dispatcher.dispatch(item)).resolves.toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: 'Federated Dispatch messages route to their Run home; omit --to and --run.'
        }
      })
    }
    await expect(
      dispatcher.dispatch(
        request('ask-handle', 'orchestration.ask', {
          from: 'term_remote_worker',
          to: '@neon',
          question: 'Proceed?'
        })
      )
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: 'Ask handle does not name the current coordinator of your owning Run.'
      }
    })
    expect(
      db.listFederationRelay({ dispatchId, direction: 'to_home', afterSequence: 0 })
    ).toHaveLength(0)

    const own = db.insertMessage({
      runId: 'run-home',
      from: 'term_coordinator',
      to: `dispatch:${dispatchId}`,
      subject: 'Review ready'
    })
    const another = db.insertMessage({
      runId: 'run-home',
      from: 'term_coordinator',
      to: 'dispatch:ctx_other',
      subject: 'Other work'
    })
    const send = (id: string, params: Record<string, unknown>) =>
      dispatcher.dispatch(
        request(id, 'orchestration.send', {
          from: 'term_remote_worker',
          subject: 'Update',
          ...params
        })
      )
    const reply = (id: string, messageId: string) =>
      dispatcher.dispatch(
        request(id, 'orchestration.reply', {
          from: 'term_remote_worker',
          id: messageId,
          body: 'I reviewed it'
        })
      )

    await expect(send('home', { to: 'run:run-home' })).resolves.toMatchObject({
      ok: true,
      result: { relay: { dispatchId, destination: 'run_home' } }
    })
    await expect(reply('own', own.id)).resolves.toMatchObject({
      ok: true,
      result: { message: { id: expect.any(String) } }
    })
    await expect(reply('other', another.id)).resolves.toMatchObject({
      ok: false,
      error: { code: 'run_home_unreachable' }
    })
    await expect(
      dispatcher.dispatch(
        request('ask-home', 'orchestration.ask', {
          from: 'term_remote_worker',
          run: 'run-home',
          wait: false,
          question: 'Proceed?'
        })
      )
    ).resolves.toMatchObject({ ok: true, result: { pending: true } })

    vi.mocked(runtime.getTerminalPaneKey).mockReturnValue(null)
    await expect(send('detached-to', { to: 'run:run-home' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'run_home_unreachable' }
    })
    await expect(send('detached-run', { run: 'run-home' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'run_home_unreachable' }
    })
    await expect(reply('detached-reply', own.id)).resolves.toMatchObject({
      ok: false,
      error: { code: 'run_home_unreachable' }
    })
    expect(
      db.listFederationRelay({ dispatchId, direction: 'to_home', afterSequence: 0 })
    ).toHaveLength(3)
    expect(db.getInbox()).toHaveLength(2)
  })
})

function request(
  id: string,
  method: 'orchestration.send' | 'orchestration.ask' | 'orchestration.reply',
  params: Record<string, unknown>
): RpcRequest {
  return {
    id: `rpc_${id}`,
    authToken: 'worker-token',
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
    orchestrationRequestId: `request_${id}`,
    method,
    params
  }
}
