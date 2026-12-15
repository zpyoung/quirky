import { NEEDS_YOU_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { holdKeyOf } from '../../../../shared/avatar/avatar-hold-keys'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItemInput } from '../../../../shared/avatar/avatar-types'
import { serializeWorkflow } from '../../../../shared/issues/workflows/workflow-yaml'
import { RUNTIME_CAPABILITIES } from '../../../../shared/protocol-version'
import { AvatarDatabase } from '../../../avatar/avatar-database'
import { AvatarHold } from '../../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../../avatar/avatar-hold-persistence'
import { AvatarRpcCallError, type AvatarRpcPort } from '../../../avatar/avatar-rpc-port'
import { AvatarSettlement } from '../../../avatar/avatar-settle'
import { createAvatarStores } from '../../../avatar/avatar-stores'
import { QUIRKY_KEY } from '../../../issues/issues-fixtures'
import {
  bugFixAt,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from '../../../issues/workflows/workflow-engine-fixtures'
import { NeedsYouLedger, setNeedsYouLedger } from '../../../needs-you/needs-you-ledger'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { MOBILE_RPC_METHOD_ALLOWLIST } from '../../runtime-rpc/runtime-rpc-mobile-method-allowlist'
import type { RpcRequest } from '../core'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'
import { NEEDS_YOU_METHODS, bindNeedsYouAnswers, bindNeedsYouWorkflows } from './needs-you'

// the production dispatcher and admission with only the Needs you handlers registered
vi.mock('./index', async () => ({
  ALL_RPC_METHODS: (await import('./needs-you')).NEEDS_YOU_METHODS
}))

const START = Date.UTC(2026, 11, 7, 9, 0, 0)

const DESKTOP_UI: RpcDispatchStreamingOptions = { caller: DESKTOP_RPC_CALLER }
const PAIRED_PHONE: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'device-phone',
  clientKind: 'mobile',
  callerScope: { kind: 'mobile' }
}
// a plain script reaches the socket with no declared client: local-cli
const LOCAL_CLI: RpcDispatchStreamingOptions = {}

// a paired desktop or web client, which `needsYou.answer` lets act for you
const RUNTIME_PAIRED: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'device-desktop',
  clientKind: 'runtime'
}

const ESCALATION: InboxItemInput = {
  kind: 'heimdall-escalation',
  source: { kind: 'watcher', id: 'watcher_1' },
  originalText: 'Deploy now or wait?',
  floor: null,
  blocked: true,
  informational: false,
  holdKey: 'heimdall:watcher_1:esc_1',
  directNotice: { channel: 'native', request: null },
  answerOptions: [
    { id: 'wait', label: 'Wait for migration' },
    { id: 'deploy', label: 'Deploy now' }
  ]
}
const PERMISSION: InboxItemInput = {
  kind: 'permission',
  source: { kind: 'permission', id: 'pane-1' },
  originalText: 'Run rm -rf dist && pnpm build',
  floor: null,
  blocked: true,
  informational: false,
  holdKey: 'perm:tab_1:leaf_1:100',
  directNotice: null
}
const LOOP_PAUSED: InboxItemInput = {
  kind: 'loop-paused',
  source: { kind: 'loop', id: 'loop_1' },
  originalText: 'The docs-sweep loop paused',
  floor: null,
  blocked: false,
  informational: false,
  holdKey: 'loop:loop_1:paused',
  directNotice: { channel: 'native', request: null }
}
const CI_FAILING: InboxItemInput = {
  kind: 'ci-failing',
  source: { kind: 'ci', id: 'pr-812' },
  originalText: 'Checks are failing on PR #812',
  floor: null,
  blocked: false,
  informational: true,
  holdKey: 'ci:repo_1::main:812',
  directNotice: null
}

type RunCall = { hostId: string; method: string; params: unknown }

/** A desktop host: its ledger over an in-memory inbox, your answer methods bound, and a runner that records what it sends. */
function needsYouHost() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission and the Needs you handlers read only these runtime members; the bindings below are keyed by this object.
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    machineNameReady: async () => {},
    getStatus: () => ({ machineName: 'build-box' }),
    registerSubscriptionCleanup: () => {}
  } as unknown as QuirkyRuntimeService
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const persistence = createInboxStoreHoldPersistence(stores.inbox)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: async () => true,
    hasReceipt: () => false,
    warn: () => {}
  })
  hold.start()
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local' })
  setNeedsYouLedger(ledger)
  const calls: RunCall[] = []
  let onRun: (call: RunCall) => void | Promise<void> = () => {}
  const rpc: AvatarRpcPort = {
    call: async () => {
      throw new Error('the avatar is not part of these tests')
    },
    isPairedHost: () => false,
    pairedHostIds: () => []
  }
  bindNeedsYouAnswers(runtime, {
    settlement: new AvatarSettlement({ stores, rpc, hold }),
    userRunner: () => async (hostId, method, params) => {
      const call = { hostId, method, params }
      calls.push(call)
      await onRun(call)
      if (method === 'heimdall:detail') {
        return { watcher: { ownerFence: { generation: 1 } }, ledger: { entries: [] } }
      }
      return {}
    }
  })
  const dispatcher = new RpcDispatcher({ runtime })
  const call = (method: string, params: object, transport: RpcDispatchStreamingOptions) => {
    const request: RpcRequest = { id: 'rpc_1', authToken: 'token', method, params }
    return dispatcher.dispatch(request, transport)
  }
  return {
    runtime,
    ledger,
    calls,
    call,
    whenRun: (handler: typeof onRun) => {
      onRun = handler
    },
    idOf: (holdKey: string) => ledger.snapshot().find((item) => item.holdKey === holdKey)?.id ?? ''
  }
}

function workflowApproval(subject: Parameters<typeof holdKeyOf>[0]): InboxItemInput {
  const holdKey = holdKeyOf(subject)
  return {
    kind: 'approval',
    source: { kind: 'issue-workflow', id: holdKey },
    originalText: 'Workflow "Hot bugs" wants to start work on QRK-1',
    floor: null,
    blocked: true,
    informational: false,
    holdKey,
    directNotice: null,
    title: 'Worktree run',
    answerOptions: [
      { id: 'approve', label: 'Approve' },
      { id: 'reject', label: 'Dismiss' }
    ]
  }
}

function offerItem(offerId: string): InboxItemInput {
  return workflowApproval({
    kind: 'issue-workflow',
    hostId: 'local',
    subject: { type: 'offer', offerId }
  })
}

/** A workflow with a pending offer for one urgent bug, and a host whose Needs you answers reach its engine. */
async function pendingOffer() {
  const host = needsYouHost()
  const workflows: WorkflowHarness = workflowHarness()
  bindNeedsYouWorkflows(host.runtime, workflows.engine)
  workflows.saveWorkflow(hotBugs())
  const issue = await workflows.fileIssue('Lock leak', { priority: 'urgent' })
  await workflows.settle()
  const run = workflows.runOf(issue.id)
  const offer = workflows.engine.runSummary(run.id).offer
  if (!offer) {
    throw new Error('the run has no open offer')
  }
  host.ledger.record(offerItem(offer.id))
  return { ...host, workflows, run, offer, itemId: host.idOf(offerItem(offer.id).holdKey) }
}

describe('needsYou.* methods', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    setNeedsYouLedger(null)
    vi.useRealTimers()
  })

  it('reads the open items with the host label, and the ended ones as recent', async () => {
    const { ledger, call } = needsYouHost()
    ledger.record(PERMISSION)
    ledger.record(CI_FAILING)
    ledger.resolve(CI_FAILING.holdKey)

    expect(await call('needsYou.snapshot', {}, LOCAL_CLI)).toMatchObject({
      ok: true,
      result: { hostLabel: 'build-box', items: [{ kind: 'permission', counted: true }] }
    })
    expect(await call('needsYou.recent', {}, DESKTOP_UI)).toMatchObject({
      ok: true,
      result: { items: [{ kind: 'ci-failing', state: 'resolved' }] }
    })
  })

  it('records who answered and where, then sends the source the answer (SC-1)', async () => {
    const { ledger, calls, call, idOf, whenRun } = needsYouHost()
    ledger.record(ESCALATION)
    // the source resolves the item as soon as it receives the answer
    whenRun((called) => {
      if (called.method === 'heimdall:command') {
        ledger.resolve(ESCALATION.holdKey, { by: 'source', at: Date.now() })
      }
    })

    const response = await call(
      'needsYou.answer',
      { itemId: idOf(ESCALATION.holdKey), optionId: 'wait', surface: 'phone' },
      PAIRED_PHONE
    )

    expect(response).toMatchObject({
      ok: true,
      result: {
        item: {
          state: 'resolved',
          resolution: { by: 'you', surface: 'phone', answerLabel: 'Wait for migration' }
        }
      }
    })
    expect(calls).toEqual([
      {
        hostId: 'local',
        method: 'heimdall:detail',
        params: { connectionId: null, pairingRevision: null, watcherId: 'watcher_1' }
      },
      {
        hostId: 'local',
        method: 'heimdall:command',
        params: {
          target: { connectionId: null, pairingRevision: null, watcherId: 'watcher_1' },
          expectedOwner: { generation: 1 },
          command: { kind: 'answer-escalation', escalationId: 'esc_1', body: 'wait' }
        }
      }
    ])
    expect(ledger.snapshot()).toEqual([])
  })

  it('refuses a late answer and says who answered first, delivering nothing twice (SC-12)', async () => {
    const { ledger, calls, call, idOf } = needsYouHost()
    ledger.record(ESCALATION)
    const itemId = idOf(ESCALATION.holdKey)
    await call('needsYou.answer', { itemId, optionId: 'wait', surface: 'phone' }, PAIRED_PHONE)

    const late = await call(
      'needsYou.answer',
      { itemId, optionId: 'deploy', surface: 'desktop' },
      DESKTOP_UI
    )

    expect(late).toMatchObject({
      ok: false,
      error: {
        code: 'conflict',
        data: {
          reason: 'item_already_resolved',
          item: { resolution: { surface: 'phone', answerLabel: 'Wait for migration' } }
        }
      }
    })
    expect(calls).toHaveLength(2)
  })

  it('leaves the item open and answerable when its action fails', async () => {
    const { ledger, call, idOf, whenRun } = needsYouHost()
    ledger.record(ESCALATION)
    const itemId = idOf(ESCALATION.holdKey)
    whenRun(() => {
      throw new AvatarRpcCallError('host_unreachable', 'down', { unreachable: true })
    })

    const failed = await call(
      'needsYou.answer',
      { itemId, optionId: 'wait', surface: 'desktop' },
      DESKTOP_UI
    )
    whenRun(() => {})
    const retried = await call(
      'needsYou.answer',
      { itemId, optionId: 'wait', surface: 'desktop' },
      DESKTOP_UI
    )

    expect(failed).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(retried).toMatchObject({ ok: true, result: { item: { state: 'resolved' } } })
  })

  it('refuses to answer a permission item, which is answered in its terminal, and a local script', async () => {
    const { ledger, calls, call, idOf } = needsYouHost()
    ledger.record(PERMISSION)
    ledger.record(ESCALATION)

    const permission = await call(
      'needsYou.answer',
      { itemId: idOf(PERMISSION.holdKey), optionId: 'allow', surface: 'desktop' },
      DESKTOP_UI
    )
    const script = await call(
      'needsYou.answer',
      { itemId: idOf(ESCALATION.holdKey), optionId: 'wait', surface: 'desktop' },
      LOCAL_CLI
    )

    expect(permission).toMatchObject({
      ok: false,
      error: { data: { reason: 'item_not_answerable' } }
    })
    expect(script).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(calls).toEqual([])
  })

  it('cancels at the source and records it as withdrawn by you, for the kinds that can be', async () => {
    const { ledger, calls, call, idOf } = needsYouHost()
    ledger.record(LOOP_PAUSED)
    ledger.record(ESCALATION)

    const stopped = await call(
      'needsYou.cancel',
      { itemId: idOf(LOOP_PAUSED.holdKey), surface: 'desktop' },
      DESKTOP_UI
    )
    const decision = await call(
      'needsYou.cancel',
      { itemId: idOf(ESCALATION.holdKey), surface: 'desktop' },
      DESKTOP_UI
    )

    expect(stopped).toMatchObject({
      ok: true,
      result: {
        item: {
          state: 'resolved',
          resolution: { by: 'you', surface: 'desktop', reason: 'withdrawn' }
        }
      }
    })
    expect(calls).toEqual([
      {
        hostId: 'local',
        method: 'loops:stop',
        params: { loopId: 'loop_1', mode: 'after-iteration' }
      }
    ])
    expect(decision).toMatchObject({
      ok: false,
      error: { data: { reason: 'item_not_cancellable' } }
    })
  })

  it('clears updates with Done or Clear all, and leaves blocking items', async () => {
    const { ledger, call, idOf } = needsYouHost()
    ledger.record(PERMISSION)
    ledger.record(CI_FAILING)
    ledger.record({ ...CI_FAILING, holdKey: 'ci:repo_1::main:900' })

    const done = await call(
      'needsYou.clear',
      { itemIds: [idOf(CI_FAILING.holdKey), idOf(PERMISSION.holdKey)], surface: 'phone' },
      PAIRED_PHONE
    )
    const all = await call('needsYou.clear', { all: true, surface: 'desktop' }, DESKTOP_UI)

    expect(done).toMatchObject({ ok: true, result: { cleared: 1 } })
    expect(all).toMatchObject({ ok: true, result: { cleared: 1 } })
    expect(ledger.snapshot()).toMatchObject([{ kind: 'permission' }])
  })

  it('approves the offer named in the hold key, for you or for a paired desktop acting for you', async () => {
    const { call, itemId, workflows, run } = await pendingOffer()

    const response = await call(
      'needsYou.answer',
      { itemId, optionId: 'approve', surface: 'desktop' },
      RUNTIME_PAIRED
    )
    await workflows.settle()

    expect(response).toMatchObject({
      ok: true,
      result: { item: { state: 'resolved', resolution: { by: 'you', answerLabel: 'Approve' } } }
    })
    expect(workflows.engine.runSummary(run.id).state).toBe('active')
    expect(workflows.launchers.worktreeRun.launched).toEqual([`${run.id}/fix`])
  })

  it('dismisses the offer when it is rejected', async () => {
    const { call, itemId, workflows, run } = await pendingOffer()

    const response = await call(
      'needsYou.answer',
      { itemId, optionId: 'reject', surface: 'phone' },
      PAIRED_PHONE
    )

    expect(response).toMatchObject({ ok: true, result: { item: { state: 'resolved' } } })
    expect(workflows.engine.runSummary(run.id).state).toBe('dismissed')
    expect(workflows.launchers.worktreeRun.launched).toEqual([])
  })

  it('refuses an answer to an offer that was superseded, and starts nothing', async () => {
    const { call, itemId, workflows, ledger } = await pendingOffer()
    workflows.changePipeline(bugFixAt('rev 2'))
    await workflows.settle()

    const response = await call(
      'needsYou.answer',
      { itemId, optionId: 'approve', surface: 'desktop' },
      DESKTOP_UI
    )

    expect(response).toMatchObject({
      ok: false,
      error: {
        code: 'conflict',
        data: { reason: 'item_already_resolved', workflowReason: 'offer_superseded' }
      }
    })
    expect(workflows.launchers.worktreeRun.launched).toEqual([])
    expect(ledger.get(itemId)?.state).not.toBe('resolved')
  })

  describe('a proposed revision', () => {
    async function proposal() {
      const host = needsYouHost()
      const workflows = workflowHarness()
      bindNeedsYouWorkflows(host.runtime, workflows.engine)
      const uid = workflows.saveWorkflow(hotBugs())
      const proposed = workflows.engine.revisions.saveWorkflow(
        {
          projectKey: QUIRKY_KEY,
          slug: 'hot-bugs',
          yaml: serializeWorkflow(hotBugs({ name: 'Hotter bugs' })),
          source: 'cli',
          byUser: false
        },
        { kind: 'unknown-agent' }
      )
      const detail = proposed.workflow.proposed
      if (!detail) {
        throw new Error('the save was not proposed')
      }
      const item = workflowApproval({
        kind: 'issue-workflow',
        hostId: 'local',
        subject: {
          type: 'revision',
          workflowUid: uid,
          rev: detail.rev,
          contentHash: detail.contentHash
        }
      })
      host.ledger.record(item)
      return { ...host, workflows, uid, itemId: host.idOf(item.holdKey), detail }
    }

    it('is accepted by you on the desktop, by the rev and text in the hold key', async () => {
      const { call, itemId, workflows, uid, detail } = await proposal()

      const response = await call(
        'needsYou.answer',
        { itemId, optionId: 'approve', surface: 'desktop' },
        DESKTOP_UI
      )

      expect(response).toMatchObject({ ok: true, result: { item: { state: 'resolved' } } })
      const live = workflows.engine.revisions.detail(uid)
      expect(live.liveRev).toBe(detail.rev)
      expect(live.name).toBe('Hotter bugs')
    })

    it('is refused for a paired desktop, which may approve a run but not accept a revision', async () => {
      const { call, itemId, workflows, uid, ledger } = await proposal()

      const response = await call(
        'needsYou.answer',
        { itemId, optionId: 'approve', surface: 'desktop' },
        RUNTIME_PAIRED
      )

      expect(response).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
      expect(workflows.engine.revisions.detail(uid).liveRev).toBe(1)
      expect(ledger.get(itemId)?.state).not.toBe('resolved')
      expect(ledger.get(itemId)?.resolution ?? null).toBeNull()
    })

    it('is rejected by you without changing the live revision', async () => {
      const { call, itemId, workflows, uid } = await proposal()

      await call('needsYou.answer', { itemId, optionId: 'reject', surface: 'phone' }, PAIRED_PHONE)

      const detail = workflows.engine.revisions.detail(uid)
      expect(detail.liveRev).toBe(1)
      expect(detail.proposed).toBeNull()
    })
  })

  it('is advertised under needs-you.v1 and reachable from the phone', () => {
    expect(RUNTIME_CAPABILITIES).toContain(NEEDS_YOU_CAPABILITY)
    for (const method of NEEDS_YOU_METHODS) {
      expect(MOBILE_RPC_METHOD_ALLOWLIST.has(method.name), method.name).toBe(true)
    }
  })
})
