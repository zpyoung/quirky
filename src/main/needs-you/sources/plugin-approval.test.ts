import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InboxBatch } from '../../../shared/avatar/avatar-types'
import { AvatarDatabase } from '../../avatar/avatar-database'
import { createAvatarDirectDelivery } from '../../avatar/avatar-direct-delivery'
import { AvatarHold } from '../../avatar/avatar-hold'
import {
  createDeliveryStoreReceipts,
  createInboxStoreHoldPersistence
} from '../../avatar/avatar-hold-persistence'
import { AvatarInbox } from '../../avatar/avatar-inbox'
import { createAvatarStores } from '../../avatar/avatar-stores'
import type { OwnerApprovalSubmitParams } from '../../../shared/plugins/owner-approvals'
import { PluginOwnerApprovalBroker } from '../../plugins/plugin-owner-approvals'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you-ledger'
import {
  bindNeedsYouPluginApprovals,
  followPluginApprovalOwners,
  pluginApprovalAttention,
  type PluginApprovalOwners
} from './plugin-approval'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const ASK: OwnerApprovalSubmitParams = {
  operationId: 'op-1',
  projectKey: 'project:p1',
  correlationId: 'corr-1',
  question: 'Ship the release?\nTwo checks are still running.',
  options: [
    { id: 'ship', label: 'Ship it' },
    { id: 'wait', label: 'Wait' }
  ]
}

function host() {
  const { ledger } = sourceTestLedger()
  setNeedsYouLedger(ledger)
  const dispatchMobileNotification = vi.fn()
  const runtime = {
    dispatchMobileNotification,
    listProjects: () => [],
    listFolderWorkspaces: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the port reads only these runtime members.
  const port = (broker: PluginOwnerApprovalBroker) =>
    pluginApprovalAttention(
      runtime as unknown as Parameters<typeof pluginApprovalAttention>[0],
      broker
    )
  return { ledger, runtime, port, dispatchMobileNotification }
}

afterEach(() => {
  setNeedsYouLedger(null)
  vi.useRealTimers()
})

describe('plugin approvals in Needs you', () => {
  it.each(['project:p1', 'folder:f1'])(
    'wakes the avatar for a Workstreams decision in %s and delivers its fallback when the lease ends',
    async (projectKey) => {
      vi.useFakeTimers()
      const stores = createAvatarStores(new AvatarDatabase(':memory:'))
      const receipts = createDeliveryStoreReceipts(stores.deliveries)
      const dispatch = vi.fn(() => ({ delivered: true }))
      const delivery = createAvatarDirectDelivery({
        receipts,
        channels: { dispatch, native: () => false, sendDecisionNow: async () => false }
      })
      const persistence = createInboxStoreHoldPersistence(stores.inbox)
      const hold = new AvatarHold({
        hostId: 'local',
        persistence,
        deliver: (item, reason) => delivery.deliverHeldItemDirect(item, reason),
        hasReceipt: receipts.has
      })
      const wakes: InboxBatch[] = []
      const inbox = new AvatarInbox({
        stores,
        wake: (batch) => {
          wakes.push(batch)
          return true
        }
      })
      const stop = hold.onItem((item) => inbox.add(item))
      const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local' })
      setNeedsYouLedger(ledger)
      const dispatchMobileNotification = vi.fn()
      const runtime = {
        dispatchMobileNotification,
        listProjects: () => [],
        listFolderWorkspaces: () => []
      }
      const broker = new PluginOwnerApprovalBroker()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this adapter only uses the three runtime members above.
      const port = pluginApprovalAttention(
        runtime as unknown as Parameters<typeof pluginApprovalAttention>[0],
        broker
      )
      hold.setPresence({ avatarHostId: 'avatar-host', expiresAt: Date.now() + 60_000 })
      try {
        const params = { ...ASK, projectKey, floor: 'scope-change' as const }
        await broker.submit('quirky.workstreams', params, port)
        await broker.submit('quirky.workstreams', params, port)

        expect(wakes).toHaveLength(1)
        expect(wakes[0]?.items).toMatchObject([
          {
            kind: 'workstream-decision',
            state: 'held',
            originalText: ASK.question,
            blocked: true,
            floor: 'scope-change',
            source: { kind: 'plugin-choice' },
            answerOptions: [
              { id: 'approve', label: 'Ship it' },
              { id: 'reject', label: 'Wait' }
            ]
          }
        ])
        expect(ledger.snapshot()).toMatchObject([{ state: 'held', counted: true }])
        expect(dispatchMobileNotification).not.toHaveBeenCalled()
        expect(dispatch).not.toHaveBeenCalled()

        hold.setPresence(null)
        await vi.runAllTimersAsync()

        expect(ledger.snapshot()).toMatchObject([{ state: 'delivered-direct', counted: true }])
        expect(dispatch).toHaveBeenCalledTimes(1)
        const item = wakes[0]?.items[0]
        expect(dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            source: 'needs-you',
            title: 'Ship the release?',
            needsYouItemId: item?.id
          })
        )
        expect(item && receipts.has(item.id)).toBe(true)

        await broker.withdraw('quirky.workstreams', params, port)
        expect(ledger.snapshot()).toEqual([])
      } finally {
        stop()
        inbox.dispose()
        ledger.dispose()
        hold.dispose()
      }
    }
  )

  it('still alerts directly for a Workstreams decision when the avatar is absent', async () => {
    const { ledger, port, dispatchMobileNotification } = host()
    const broker = new PluginOwnerApprovalBroker()

    await broker.submit('quirky.workstreams', ASK, port(broker))

    expect(ledger.snapshot()).toMatchObject([
      { kind: 'workstream-decision', state: 'direct', counted: true }
    ])
    expect(dispatchMobileNotification).toHaveBeenCalledTimes(1)
  })

  it('titles a finished workstream by its name and dates it from when it was reported', async () => {
    const { ledger, port } = host()
    const broker = new PluginOwnerApprovalBroker()
    const reportedAt = Date.now() - 20 * 60 * 60 * 1000
    const update = (operationId: string, name: string, occurredAt: number) => ({
      operationId,
      projectKey: 'folder:digest',
      correlationId: operationId,
      informational: true as const,
      occurredAt,
      question: `${name}\n\nReported: Service PR #16 and web PR #15 merged after independent review.\n\nNext: Open the digest waiting list.`
    })

    await broker.submit(
      'quirky.workstreams',
      update('summary:ws-1:1', 'WRK3-3: Copy a week of the digest as Markdown', reportedAt),
      port(broker)
    )
    // a clock running ahead on the plugin side must not date an update after it arrived
    await broker.submit(
      'quirky.workstreams',
      update('summary:ws-2:1', 'Notes on changes', Date.now() + 60_000),
      port(broker)
    )

    const items = ledger.snapshot()
    expect(items.find((entry) => entry.title?.startsWith('WRK3-3'))).toMatchObject({
      kind: 'agent-finished',
      group: 'update',
      title: 'WRK3-3: Copy a week of the digest as Markdown',
      waitStartAt: reportedAt
    })
    const notes = items.find((entry) => entry.title === 'Notes on changes')
    expect(notes?.waitStartAt).toBe(notes?.createdAt)
  })

  it('keeps a question waiting from when it arrived even if it claims an earlier time', async () => {
    const { ledger, port } = host()
    const broker = new PluginOwnerApprovalBroker()

    await broker.submit('quirky.example', { ...ASK, occurredAt: 1 }, port(broker))

    const [question] = ledger.snapshot()
    expect(question?.kind).toBe('approval')
    expect(question?.waitStartAt).toBe(question?.createdAt)
  })

  it('keeps the plugin’s own options answerable and alerts once across a host restart', async () => {
    const { ledger, port, dispatchMobileNotification } = host()
    const first = new PluginOwnerApprovalBroker()
    const before = await first.submit('lab.probe', ASK, port(first))
    const restarted = new PluginOwnerApprovalBroker()
    const after = await restarted.submit('lab.probe', ASK, port(restarted))

    expect(after.approvalId).toBe(before.approvalId)
    expect(ledger.snapshot()).toMatchObject([
      {
        kind: 'approval',
        answerShape: 'options',
        answerOptions: [
          { id: 'approve', label: 'Ship it' },
          { id: 'reject', label: 'Wait' }
        ],
        title: 'Ship the release?',
        context: 'Two checks are still running.',
        counted: true
      }
    ])
    expect(dispatchMobileNotification).toHaveBeenCalledTimes(1)
  })

  it('ends the item on withdraw, including one the plugin never resubmitted', async () => {
    const { ledger, port } = host()
    const first = new PluginOwnerApprovalBroker()
    await first.submit('lab.probe', ASK, port(first))
    const restarted = new PluginOwnerApprovalBroker()

    const result = await restarted.withdraw(
      'lab.probe',
      { projectKey: 'project:p1', correlationId: 'corr-1' },
      port(restarted)
    )

    expect(result).toEqual({ withdrawn: true })
    expect(ledger.snapshot()).toEqual([])
  })

  it('ends a plugin’s items when its owner disables it, not when its run merely stops', async () => {
    const { ledger, port } = host()
    const broker = new PluginOwnerApprovalBroker()
    const approvals = port(broker)
    await broker.submit('lab.probe', ASK, approvals)
    const disabled: string[] = []
    let changed = (): void => {}
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the follower reads only the key and consent fields.
    const plugin = {
      pluginKey: 'lab.probe',
      consentFingerprint: 'f1',
      manifest: {}
    } as NonNullable<ReturnType<PluginApprovalOwners['findValidPlugin']>>
    followPluginApprovalOwners(broker, {
      onChanged: (listener) => {
        changed = () => listener({ contentPacksChanged: true })
        return () => {}
      },
      findValidPlugin: () => plugin,
      getDiscovered: () => [],
      options: {
        isPluginSystemEnabled: () => true,
        getDisabledPlugins: () => disabled,
        getPluginConsents: () => ({ 'lab.probe': 'f1' })
      }
    })

    approvals.revokePlugin('lab.probe')
    expect(ledger.snapshot()).toHaveLength(1)

    disabled.push('lab.probe')
    changed()

    expect(ledger.snapshot()).toEqual([])
    expect(broker.changes('lab.probe', { projectKey: 'project:p1' }).items).toMatchObject([
      { state: 'expired', correlationId: 'corr-1' }
    ])
  })

  it.each([
    ['disabled', { disabled: true }, true],
    ['uninstalled', { uninstalled: true }, true],
    ['taken off the project', { projects: ['project:p2'] }, true],
    ['waiting for re-consent', { consent: 'older' }, false],
    ['off with the plugin system', { systemOff: true }, false],
    ['a development build that is broken', { broken: 'lab.probe' }, false],
    ['a development build whose manifest is unreadable', { broken: 'unreadable' }, false]
  ])('expires an accepted answer only when the plugin is %s', async (_name, change, expired) => {
    const { ledger, runtime, port } = host()
    const broker = new PluginOwnerApprovalBroker()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: binding only keys a map by this object.
    bindNeedsYouPluginApprovals(
      runtime as unknown as Parameters<typeof bindNeedsYouPluginApprovals>[0],
      broker
    )
    await broker.submit('lab.probe', ASK, port(broker))
    const stored = broker.prepareAnswer({ pluginKey: 'lab.probe', ...ASK, actor: 'desktop' })
    const itemId = ledger.snapshot()[0]?.id ?? ''
    ledger.claim(itemId, { by: 'you', reason: 'answered', at: Date.now() }, stored ?? undefined)
    broker.resolve({
      pluginKey: 'lab.probe',
      ...ASK,
      actor: 'desktop',
      stored: stored ?? undefined
    })
    ledger.resolveItem(itemId)

    const state: {
      disabled?: boolean
      uninstalled?: boolean
      projects?: string[]
      consent?: string
      systemOff?: boolean
      broken?: string
    } = change
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the follower reads only the key, scope and consent fields.
    const plugin = {
      pluginKey: 'lab.probe',
      consentFingerprint: 'f1',
      projectScopes: state.projects ?? ['project:p1'],
      manifest: {}
    } as NonNullable<ReturnType<PluginApprovalOwners['findValidPlugin']>>
    const broken = {
      rootDir: '/dev/probe',
      isDev: true,
      error: 'invalid build',
      ...(state.broken === 'unreadable' ? {} : { pluginKey: 'lab.probe' })
    }
    // discovery still lists the others, so an uninstall does not look like discovery not having run
    const discovered = state.broken
      ? [broken]
      : state.uninstalled
        ? [{ ...plugin, pluginKey: 'lab.other' }]
        : [plugin]
    followPluginApprovalOwners(broker, {
      onChanged: () => () => {},
      findValidPlugin: () => (state.uninstalled || state.broken ? null : plugin),
      getDiscovered: () => discovered,
      options: {
        isPluginSystemEnabled: () => !state.systemOff,
        getDisabledPlugins: () => (state.disabled ? ['lab.probe'] : []),
        getPluginConsents: (): Record<string, string> =>
          state.uninstalled
            ? {}
            : state.broken
              ? { 'dev.abc123': 'f1' }
              : { 'lab.probe': state.consent ?? 'f1' }
      }
    })

    expect(ledger.pendingOwnerAnswers()).toHaveLength(expired ? 0 : 1)
    const page = broker.changes('lab.probe', { projectKey: 'project:p1', acknowledges: true })
    expect(page.items).toHaveLength(expired ? 0 : 1)
  })

  it('ends a persisted approval whose hold key no longer parses', () => {
    const { ledger, runtime } = host()
    ledger.record({
      kind: 'approval',
      source: { kind: 'gone', id: 'gone:local:offer:1' },
      originalText: 'Start work?',
      floor: null,
      blocked: true,
      informational: false,
      holdKey: 'gone:local:offer:1',
      directNotice: null
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: binding only keys a map by this object.
    bindNeedsYouPluginApprovals(
      runtime as unknown as Parameters<typeof bindNeedsYouPluginApprovals>[0],
      new PluginOwnerApprovalBroker()
    )

    expect(ledger.snapshot()).toEqual([])
    expect(ledger.recent(Date.now())).toMatchObject([{ resolution: { reason: 'source-gone' } }])
  })

  it('reads from the start for a cursor issued before a restart', async () => {
    const broker = new PluginOwnerApprovalBroker()
    await broker.submit('lab.probe', ASK)
    broker.resolve({ pluginKey: 'lab.probe', ...ASK, optionId: 'ship', actor: 'desktop' })

    const page = broker.changes('lab.probe', { projectKey: 'project:p1', cursor: 'deadbeef.900' })

    expect(page.items).toHaveLength(1)
  })
})
