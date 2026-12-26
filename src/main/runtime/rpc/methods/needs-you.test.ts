import {
  AVATAR_REVIEWED_CHANGE_CAPABILITY,
  NEEDS_YOU_CAPABILITY
} from '../../../../shared/avatar/avatar-capability'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_LOG_BODY_MAX_BYTES,
  type InboxItemInput
} from '../../../../shared/avatar/avatar-types'
import { RUNTIME_CAPABILITIES } from '../../../../shared/protocol-version'
import { AvatarDatabase } from '../../../avatar/avatar-database'
import { AvatarHold } from '../../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../../avatar/avatar-hold-persistence'
import { AvatarRpcCallError, type AvatarRpcPort } from '../../../avatar/avatar-rpc-port'
import { AvatarSettlement } from '../../../avatar/avatar-settle'
import { createAvatarStores, type AvatarStores } from '../../../avatar/avatar-stores'
import { running, runningTurn, type AvatarRig } from '../../../avatar/avatar-runtime.test-fixture'
import { NeedsYouLedger, setNeedsYouLedger } from '../../../needs-you/needs-you-ledger'
import {
  bindNeedsYouPluginApprovals,
  pluginApprovalAttention
} from '../../../needs-you/sources/plugin-approval'
import { PluginOwnerApprovalBroker } from '../../../plugins/plugin-owner-approvals'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { MOBILE_RPC_METHOD_ALLOWLIST } from '../../runtime-rpc/runtime-rpc-mobile-method-allowlist'
import type { RpcContext, RpcRequest } from '../core'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'
import { bindAvatarSettlement, bindAvatarStores } from './avatar'
import { NEEDS_YOU_METHODS, bindNeedsYouAnswers } from './needs-you'

// the production dispatcher and admission with only the Needs you handlers registered
vi.mock('./index', async () => ({
  ALL_RPC_METHODS: [
    ...(await import('./needs-you')).NEEDS_YOU_METHODS,
    ...(await import('./avatar')).AVATAR_METHODS
  ]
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
function needsYouHost(stores = createAvatarStores(new AvatarDatabase(':memory:'))) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission and the Needs you handlers read only these runtime members; the bindings below are keyed by this object.
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    machineNameReady: async () => {},
    getStatus: () => ({ machineName: 'build-box' }),
    registerSubscriptionCleanup: () => {},
    dispatchMobileNotification: () => {},
    listProjects: () => [],
    listFolderWorkspaces: () => []
  } as unknown as QuirkyRuntimeService
  bindAvatarStores(runtime, stores)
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
  const settlement = new AvatarSettlement({ stores, rpc, hold })
  const binding = {
    settlement,
    userRunner:
      (context: Pick<RpcContext, 'caller' | 'clientKind' | 'pairedDeviceId'>) =>
      async (hostId: string, method: string, params: unknown) => {
        if (method === 'needsYou.answer') {
          const response = await call(method, params, context)
          if (!response.ok) {
            throw new Error(response.error.message)
          }
          return response.result
        }
        const called = { hostId, method, params }
        calls.push(called)
        await onRun(called)
        if (method === 'heimdall:detail') {
          return { watcher: { ownerFence: { generation: 1 } }, ledger: { entries: [] } }
        }
        return {}
      }
  }
  bindNeedsYouAnswers(runtime, binding)
  bindAvatarSettlement(runtime, binding)
  const dispatcher = new RpcDispatcher({ runtime })
  const call = (method: string, params: unknown, transport: RpcDispatchStreamingOptions) => {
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
    stores,
    hold,
    settlement,
    idOf: (holdKey: string) => ledger.snapshot().find((item) => item.holdKey === holdKey)?.id ?? ''
  }
}

/** A host with one plugin approval open, submitted the way a plugin worker submits it. */
async function pluginApproval({
  floor,
  pluginKey = 'lab.probe',
  held = false,
  stores,
  options = [
    { id: 'approve', label: 'Force-push' },
    { id: 'reject', label: 'Keep it' }
  ]
}: {
  floor?: 'irreversible'
  pluginKey?: string
  held?: boolean
  stores?: AvatarStores
  options?: { id: string; label: string }[]
} = {}) {
  const host = needsYouHost(stores)
  if (held) {
    host.hold.setPresence({ avatarHostId: 'avatar-host', expiresAt: Date.now() + 60_000 })
  }
  const broker = new PluginOwnerApprovalBroker()
  bindNeedsYouPluginApprovals(host.runtime, broker)
  await broker.submit(
    pluginKey,
    {
      operationId: 'op-1',
      projectKey: 'project:p1',
      correlationId: 'corr-1',
      question: 'Force-push the branch?',
      options,
      ...(floor ? { floor } : {})
    },
    pluginApprovalAttention(host.runtime, broker)
  )
  const itemId = host.ledger.snapshot()[0]?.id ?? ''
  const resolutions = () => broker.changes(pluginKey, { projectKey: 'project:p1' }).items
  return { ...host, broker, itemId, resolutions }
}

const avatars: AvatarRig[] = []

async function avatarPastSeed(working = false): Promise<AvatarRig> {
  const rig = await running()
  avatars.push(rig)
  rig.host.journal.items = [runningTurn('seed-turn', 'seed-row', 1)]
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('seed-turn'))
  if (!working) {
    rig.host.journal.items = []
    rig.host.completeTurn('avatar-1', 'seed-turn')
  }
  rig.host.journal.working = working
  return rig
}

function answerUpdates(rig: AvatarRig) {
  return rig.host.sent.map(({ text }) => {
    const body = text.slice(text.indexOf('>') + 1, text.lastIndexOf('</inbox-batch>'))
    return JSON.parse(body)
  })
}

describe('needsYou.* methods', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    for (const rig of avatars.splice(0)) {
      rig.runtime.dispose()
      rig.stores.database.close()
    }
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

  it('offers Approve on a reviewed change only to clients that show the change first', async () => {
    const { ledger, call, idOf } = needsYouHost()
    const change: InboxItemInput = {
      ...PERMISSION,
      kind: 'approval',
      source: { kind: 'ask', id: 'ask_1' },
      holdKey: 'approval:local:ask_1',
      review: { pluginKey: 'quirky.pipelines', projectKey: 'project:shop', recordId: 'fix' }
    }
    ledger.record(change)
    const answer = { itemId: idOf(change.holdKey), optionId: 'approve', surface: 'phone' }

    expect(await call('needsYou.snapshot', {}, PAIRED_PHONE)).toMatchObject({
      ok: true,
      result: { items: [{ answerOptions: [], answerShape: 'none' }] }
    })
    expect(await call('needsYou.answer', answer, PAIRED_PHONE)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Update Quirky') }
    })
    const updated = { ...PAIRED_PHONE, clientCapabilities: [AVATAR_REVIEWED_CHANGE_CAPABILITY] }
    for (const client of [updated, DESKTOP_UI]) {
      expect(await call('needsYou.snapshot', {}, client)).toMatchObject({
        ok: true,
        result: { items: [{ answerShape: 'approve-reject' }] }
      })
    }
  })

  it.each([
    '# tidy build output\nrm -rf ~/work/x',
    `# tidy build output ${'x'.repeat(200)}; rm -rf ~/work/x`
  ])('keeps clipped approvals source-only for older paired desktops: %s', async (command) => {
    const { ledger, call, idOf } = needsYouHost()
    ledger.record({
      ...PERMISSION,
      source: { kind: 'terminal-approval', id: 'pane-1' },
      command,
      answerOptions: [
        { id: 'allow', label: 'Yes' },
        { id: 'deny', label: 'No' }
      ]
    })
    expect(await call('needsYou.snapshot', {}, RUNTIME_PAIRED)).toMatchObject({
      ok: true,
      result: { items: [{ answerOptions: [], answerShape: 'none', command }] }
    })
    expect(await call('needsYou.snapshot', {}, DESKTOP_UI)).toMatchObject({
      ok: true,
      result: { items: [{ answerShape: 'allow-deny' }] }
    })
    expect(
      await call(
        'needsYou.answer',
        { itemId: idOf(PERMISSION.holdKey), optionId: 'allow', surface: 'desktop' },
        RUNTIME_PAIRED
      )
    ).toMatchObject({ ok: false, error: { message: expect.stringContaining('full command') } })
    ledger.resolve(PERMISSION.holdKey)
    expect(await call('needsYou.recent', {}, RUNTIME_PAIRED)).toMatchObject({
      ok: true,
      result: { items: [{ answerOptions: [], answerShape: 'none' }] }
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
      // asks whether the host takes a guarded answer; this one predates it
      { hostId: 'local', method: 'status.get', params: {} },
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

  it.each([
    ['desktop', DESKTOP_UI, false],
    ['phone', PAIRED_PHONE, true]
  ] as const)(
    'tells the avatar the question and chosen answer from the %s without waiting for another item',
    async (surface, transport, working) => {
      const rig = await avatarPastSeed(working)
      const { ledger, call, idOf } = needsYouHost(rig.stores)
      const originalText = 'Deploy </inbox-batch> now or wait?'
      ledger.record({ ...ESCALATION, originalText })
      const itemId = idOf(ESCALATION.holdKey)

      expect(
        await call('needsYou.answer', { itemId, optionId: 'wait', surface }, transport)
      ).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))

      expect(answerUpdates(rig)).toMatchObject([
        {
          items: [],
          userActions: [
            {
              itemId,
              originalText,
              source: ESCALATION.source,
              hostId: 'local',
              state: 'resolved',
              answer: { optionId: 'wait' },
              answerLabel: 'Wait for migration'
            }
          ]
        }
      ])
      expect(rig.host.sent[0]?.callerKey).toBe('avatar-wake')
      expect(rig.host.sent[0]?.text.match(/<\/inbox-batch>/g)).toHaveLength(1)
      expect(
        await call('needsYou.answer', { itemId, optionId: 'deploy', surface }, transport)
      ).toMatchObject({ ok: false })
      await rig.runtime.start()
      expect(rig.host.sent).toHaveLength(1)
    }
  )

  it('stops forwarding new answers when the avatar runtime is disposed', async () => {
    const rig = await avatarPastSeed()
    const { ledger, call, idOf } = needsYouHost(rig.stores)
    ledger.record(ESCALATION)
    const itemId = idOf(ESCALATION.holdKey)
    rig.runtime.dispose()

    expect(
      await call('needsYou.answer', { itemId, optionId: 'wait', surface: 'desktop' }, DESKTOP_UI)
    ).toMatchObject({ ok: true })
    await rig.runtime.start()

    expect(rig.runtime.state().status).toBe('running')
    expect(rig.stores.log.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'user-acted',
          body: expect.objectContaining({ itemId, answer: { optionId: 'wait' } })
        })
      ])
    )
    expect(rig.host.sent).toEqual([])
  })

  it('notifies the avatar of a plugin choice that bypasses settlement', async () => {
    const rig = await avatarPastSeed()
    const { call, itemId, resolutions } = await pluginApproval({ stores: rig.stores })

    expect(
      await call('needsYou.answer', { itemId, optionId: 'approve', surface: 'desktop' }, DESKTOP_UI)
    ).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))

    expect(resolutions()).toMatchObject([{ optionId: 'approve' }])
    expect(answerUpdates(rig)).toMatchObject([
      { userActions: [{ itemId, answer: { optionId: 'approve' }, answerLabel: 'Force-push' }] }
    ])
  })

  it.each(['Wait until the migration is done. ', '等迁移完成再部署。'])(
    'does not report a failed answer, and bounds a long answer starting with %s after retry',
    async (prefix) => {
      const rig = await avatarPastSeed()
      const { ledger, call, idOf, whenRun } = needsYouHost(rig.stores)
      ledger.record(ESCALATION)
      const itemId = idOf(ESCALATION.holdKey)
      const text = prefix.repeat(1000)
      whenRun(() => {
        throw new AvatarRpcCallError('host_unreachable', 'down', { unreachable: true })
      })

      expect(
        await call('needsYou.answer', { itemId, text, surface: 'desktop' }, DESKTOP_UI)
      ).toMatchObject({ ok: false })
      await rig.runtime.start()
      expect(rig.host.sent).toEqual([])
      whenRun(() => {})
      expect(
        await call('needsYou.answer', { itemId, text, surface: 'desktop' }, DESKTOP_UI)
      ).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))

      expect(answerUpdates(rig)).toMatchObject([
        {
          userActions: [
            {
              itemId,
              truncated: true,
              answer: {
                truncated: true,
                preview: expect.stringContaining(prefix)
              }
            }
          ]
        }
      ])
      const recorded = rig.stores.log.list().find((entry) => entry.body.itemId === itemId)
      expect(recorded).toBeDefined()
      expect(Buffer.byteLength(JSON.stringify(recorded?.body), 'utf8')).toBeLessThanOrEqual(
        AVATAR_LOG_BODY_MAX_BYTES
      )
    }
  )

  it('includes the option wording for an answer from an older avatar card', async () => {
    const rig = await avatarPastSeed()
    const { ledger, call, idOf } = needsYouHost(rig.stores)
    ledger.record(ESCALATION)
    const itemId = idOf(ESCALATION.holdKey)

    expect(await call('avatar.answer', { itemId, optionId: 'wait' }, DESKTOP_UI)).toMatchObject({
      ok: true
    })
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))

    expect(answerUpdates(rig)).toMatchObject([
      { userActions: [{ itemId, answer: { optionId: 'wait' }, answerLabel: 'Wait for migration' }] }
    ])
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
    expect(calls).toHaveLength(3)
  })

  it('lets a released phone dismiss an escalation the watcher is not waiting on', async () => {
    const { ledger, calls, call, idOf } = needsYouHost()
    ledger.record({ ...ESCALATION, answerOptions: [{ id: 'dismiss', label: 'Dismiss' }] })
    const itemId = idOf(ESCALATION.holdKey)

    expect(
      await call('needsYou.answer', { itemId, text: 'Retry it', surface: 'phone' }, PAIRED_PHONE)
    ).toMatchObject({ ok: false, error: { message: expect.stringContaining('Dismiss') } })
    expect(ledger.snapshot()).toMatchObject([{ id: itemId, resolution: null }])
    expect(
      await call('needsYou.answer', { itemId, optionId: 'dismiss', surface: 'phone' }, PAIRED_PHONE)
    ).toMatchObject({
      ok: true,
      result: {
        item: {
          state: 'resolved',
          resolution: { by: 'you', reason: 'cleared', answerLabel: 'Dismiss' }
        }
      }
    })
    expect(calls).toEqual([])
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

  it('resolves a plugin approval once, as the caller, and refuses the second answer', async () => {
    const { call, itemId, resolutions } = await pluginApproval()
    const answer = { itemId, optionId: 'approve', surface: 'desktop' }

    const first = await call('needsYou.answer', answer, RUNTIME_PAIRED)
    const second = await call('needsYou.answer', answer, DESKTOP_UI)

    expect(first).toMatchObject({ ok: true, result: { item: { state: 'resolved' } } })
    expect(second).toMatchObject({
      ok: false,
      error: { data: { reason: 'item_already_resolved' } }
    })
    expect(resolutions()).toMatchObject([{ optionId: 'approve', actor: 'paired-desktop' }])
  })

  it.each([
    ['desktop', 'phone'],
    ['phone', 'desktop']
  ] as const)('accepts exactly one answer when the %s beats the %s', async (first, second) => {
    const { call, itemId, resolutions, ledger } = await pluginApproval()
    const from = { desktop: DESKTOP_UI, phone: PAIRED_PHONE }
    const option = { desktop: 'approve', phone: 'reject' }
    const send = (who: 'desktop' | 'phone') =>
      call('needsYou.answer', { itemId, optionId: option[who], surface: who }, from[who])

    const [won, lost] = await Promise.all([send(first), send(second)])

    expect(won).toMatchObject({ ok: true, result: { item: { answerDelivery: 'pending' } } })
    expect(lost).toMatchObject({
      ok: false,
      error: {
        data: {
          reason: 'item_already_resolved',
          item: { resolution: { surface: first }, answerDelivery: 'pending' }
        }
      }
    })
    expect(ledger.pendingOwnerAnswers()).toMatchObject([
      { ownerAnswer: { optionId: option[first], actor: first } }
    ])
    expect(resolutions()).toMatchObject([{ optionId: option[first] }])
  })

  it('never puts a typed plugin answer on the item the loser, the stream or Recent get', async () => {
    const stores = createAvatarStores(new AvatarDatabase(':memory:'))
    const { call, itemId, resolutions, ledger } = await pluginApproval({ options: [], stores })
    const heard: unknown[] = []
    ledger.onChange((item) => heard.push(item))
    const reply = { itemId, text: 'The vault code is 4471.' }

    const won = await call('needsYou.answer', { ...reply, surface: 'phone' }, PAIRED_PHONE)
    const lost = await call('needsYou.answer', { ...reply, surface: 'desktop' }, DESKTOP_UI)
    const recent = await call('needsYou.recent', {}, DESKTOP_UI)

    expect(lost).toMatchObject({ ok: false, error: { data: { item: { id: itemId } } } })
    expect(recent).toMatchObject({ ok: true, result: { items: [{ id: itemId }] } })
    expect(heard).not.toEqual([])
    // the avatar's log is sent to its agent and read by paired clients and the CLI
    expect(stores.log.list()).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'user-acted' })])
    )
    expect(JSON.stringify([won, lost, recent, heard, stores.log.list()])).not.toContain(
      'vault code'
    )
    expect(resolutions()).toMatchObject([{ text: reply.text }])
  })

  it('keeps a free-text answer across a restart and refuses a late phone', async () => {
    const stores = createAvatarStores(new AvatarDatabase(':memory:'))
    const { call, itemId } = await pluginApproval({ stores, options: [] })
    const reply = { itemId, text: 'Wait until Friday.', surface: 'desktop' }
    const tooLong = await call('needsYou.answer', { ...reply, text: 'x'.repeat(4001) }, DESKTOP_UI)
    expect(tooLong).toMatchObject({ ok: false })
    expect(await call('needsYou.answer', reply, DESKTOP_UI)).toMatchObject({ ok: true })

    const restarted = needsYouHost(stores)
    const broker = new PluginOwnerApprovalBroker()
    bindNeedsYouPluginApprovals(restarted.runtime, broker)
    const late = await restarted.call(
      'needsYou.answer',
      { ...reply, text: 'Go now.', surface: 'phone' },
      PAIRED_PHONE
    )

    expect(late).toMatchObject({
      ok: false,
      error: { data: { reason: 'item_already_resolved' } }
    })
    expect(broker.changes('lab.probe', { projectKey: 'project:p1' }).items).toMatchObject([
      { optionId: null, text: 'Wait until Friday.' }
    ])
  })

  it('leaves an approval with a floor to a person', async () => {
    const { call, itemId, resolutions, ledger } = await pluginApproval({ floor: 'irreversible' })
    const answer = { itemId, optionId: 'approve', surface: 'desktop' }

    const paired = await call('needsYou.answer', answer, RUNTIME_PAIRED)

    expect(paired).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(ledger.get(itemId)?.state).not.toBe('resolved')
    expect(resolutions()).toEqual([])

    await call('needsYou.answer', { ...answer, surface: 'phone' }, PAIRED_PHONE)
    expect(resolutions()).toMatchObject([{ actor: 'phone' }])
  })

  it('turns the approve and reject a released phone sends into the plugin’s own two options', async () => {
    const { call, itemId, resolutions } = await pluginApproval({
      options: [
        { id: 'ship', label: 'Ship it' },
        { id: 'wait', label: 'Wait' }
      ]
    })

    await call('needsYou.answer', { itemId, optionId: 'reject', surface: 'phone' }, PAIRED_PHONE)

    expect(resolutions()).toMatchObject([{ optionId: 'wait' }])
  })

  it.each([
    ['desktop', DESKTOP_UI],
    ['phone', PAIRED_PHONE]
  ] as const)(
    'answers a held Workstreams decision from the %s avatar card through its plugin broker exactly once',
    async (surface, transport) => {
      const { call, itemId, ledger, resolutions, calls } = await pluginApproval({
        pluginKey: 'quirky.workstreams',
        held: true,
        options: [
          { id: 'ship', label: 'Ship it' },
          { id: 'wait', label: 'Wait' }
        ]
      })
      expect(ledger.get(itemId)).toMatchObject({ kind: 'workstream-decision', state: 'held' })

      const answer = { itemId, optionId: 'reject' }
      expect(await call('avatar.answer', answer, transport)).toMatchObject({
        ok: true,
        result: {
          item: {
            id: itemId,
            state: 'resolved',
            resolution: { by: 'you', surface, answerLabel: 'Wait' }
          }
        }
      })
      expect(await call('avatar.answer', answer, transport)).toMatchObject({ ok: false })
      expect(resolutions()).toMatchObject([{ optionId: 'wait', actor: surface }])
      expect(resolutions()).toHaveLength(1)
      expect(calls).toEqual([])
    }
  )

  it.each([undefined, 'irreversible'] as const)(
    'keeps a Workstreams decision with floor %s held when a rule or an agent tries to answer it',
    async (floor) => {
      const { call, itemId, ledger, resolutions, stores, settlement } = await pluginApproval({
        pluginKey: 'quirky.workstreams',
        held: true,
        ...(floor ? { floor } : {})
      })
      const rule = stores.rules.add(
        {
          text: 'Approve Workstreams decisions',
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null },
          coversKinds: ['workstream-decision']
        },
        'user'
      )

      await expect(
        settlement.settle({ itemId, ruleId: rule.id, answer: { optionId: 'approve' } })
      ).rejects.toMatchObject({
        code: 'avatar_cannot_settle',
        detail: { reason: 'kind-is-yours' }
      })
      expect(
        await call(
          'avatar.answer',
          { itemId, optionId: 'approve' },
          {
            caller: { kind: 'avatar', sessionId: 'avatar-session' }
          }
        )
      ).toMatchObject({
        ok: false,
        error: { code: 'unauthorized' }
      })
      expect(ledger.get(itemId)).toMatchObject({ state: 'held', floor: floor ?? null })
      expect(resolutions()).toEqual([])
    }
  )

  it('lets neither the avatar nor a rule settle a plugin approval', async () => {
    const { itemId, resolutions, ledger, stores, hold } = await pluginApproval()
    const rule = stores.rules.add(
      {
        text: 'Approve plugin requests',
        kind: 'judgment',
        action: null,
        scope: { kind: 'global', id: null },
        coversKinds: ['approval']
      },
      'user'
    )
    const run = vi.fn()
    const settlement = new AvatarSettlement({
      stores,
      hold,
      rpc: { call: run, isPairedHost: () => false, pairedHostIds: () => [] }
    })
    const answer = { optionId: 'approve' }

    await expect(settlement.settle({ itemId, ruleId: rule.id, answer })).rejects.toThrow()
    await expect(settlement.answer({ itemId, ...answer }, run)).rejects.toThrow()

    expect(run).not.toHaveBeenCalled()
    expect(ledger.get(itemId)?.state).toBe('direct')
    expect(resolutions()).toEqual([])
  })

  it('sends the item as it ended when the plugin withdrew it before the card closed', async () => {
    const { call, itemId, broker } = await pluginApproval()
    await broker.withdraw('lab.probe', { projectKey: 'project:p1', correlationId: 'corr-1' })

    const late = await call(
      'needsYou.answer',
      { itemId, optionId: 'approve', surface: 'desktop' },
      DESKTOP_UI
    )

    expect(late).toMatchObject({
      ok: false,
      error: {
        data: {
          reason: 'item_already_resolved',
          item: { id: itemId, state: 'resolved', resolution: { by: 'source' } }
        }
      }
    })
  })

  it('keeps the item open when the plugin has not resubmitted since the host started', async () => {
    const { call, itemId, runtime, ledger } = await pluginApproval()
    bindNeedsYouPluginApprovals(runtime, new PluginOwnerApprovalBroker())

    const response = await call(
      'needsYou.answer',
      { itemId, optionId: 'approve', surface: 'desktop' },
      DESKTOP_UI
    )

    expect(response).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(ledger.get(itemId)?.state).not.toBe('resolved')
    expect(ledger.get(itemId)?.resolution ?? null).toBeNull()
  })

  it('is advertised under needs-you.v1 and reachable from the phone', () => {
    expect(RUNTIME_CAPABILITIES).toContain(NEEDS_YOU_CAPABILITY)
    for (const method of NEEDS_YOU_METHODS) {
      expect(MOBILE_RPC_METHOD_ALLOWLIST.has(method.name), method.name).toBe(true)
    }
  })
})
