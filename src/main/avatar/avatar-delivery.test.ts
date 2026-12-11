import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_DELIVERY_DEADLINE_MS,
  AVATAR_PRESENCE_TTL_MS,
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  type InboxItemInput,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  DecisionAsks,
  type DecisionAskDeps,
  type DecisionNotice
} from '../fork-workstreams/workstream-decision-asks'
import { RuntimeMobileNotificationController } from '../runtime/runtime-mobile-notification-controller'
import {
  AVATAR_LATE_NOTE,
  createAvatarDirectDelivery,
  notifyWithReceipt
} from './avatar-direct-delivery'
import { AvatarDatabase } from './avatar-database'
import { REMOTE_HOST, inboxItem } from './avatar-gate.test-fixture'
import { AvatarHold } from './avatar-hold'
import { AvatarHeldItemsFile } from './avatar-hold-persistence'
import {
  AvatarPass,
  avatarBatchNotificationId,
  type AvatarBatchNotice,
  type AvatarPassDeps
} from './avatar-pass'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { createAvatarStores, type AvatarStores } from './avatar-stores'

const START = Date.UTC(2026, 11, 4, 12, 0, 0)

function decision(id: string, overrides: Partial<Decision> = {}): Decision {
  return {
    id,
    number: 1,
    question: `Ship ${id}?`,
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'waiting-on-you',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: '2026-12-04T11:00:00.000Z',
    updatedAt: '2026-12-04T11:00:00.000Z',
    ...overrides
  }
}

function workstream(decisions: Decision[]): Workstream {
  return {
    id: 'ws1',
    schemaVersion: 1,
    name: 'checkout tax',
    slug: 'checkout-tax',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/checkout-tax',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'claude_orchestrator_1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [],
    todos: [],
    activity: [],
    liaison: null,
    decisions,
    rules: []
  }
}

/** A ledger with one workstream, the real DecisionAsks over it, and every notice it sends. */
function liaisonLedger(decisions: Decision[]) {
  let record = workstream(decisions)
  const notices: DecisionNotice[] = []
  const timers: { ms: number; cancelled: boolean }[] = []
  const deps: DecisionAskDeps = {
    workstreams: {
      get: () => ({ workstream: structuredClone(record) }),
      mutate: async (_id, change) => {
        const draft = structuredClone(record)
        change(draft)
        record = draft
        return structuredClone(record)
      },
      activeIds: async () => ['ws1']
    },
    registry: {
      register: async () => ({ askId: 'ask_unused' }),
      answer: () => ({ committed: false }),
      cancel: () => ({ committed: false }),
      onAskChanged: () => () => {},
      getAnswer: async () => null,
      touch: () => {}
    },
    notify: (notice) => notices.push(notice),
    dismissNotice: () => {},
    canMove: () => true,
    paneKeyFor: () => 'tab:leaf',
    now: () => Date.now(),
    setTimer: (_fn, ms) => {
      const timer = { ms, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    }
  }
  const asks = new DecisionAsks(deps, async () => {})
  return { asks, notices, timers, record: () => record, mutate: deps.workstreams.mutate }
}

function heldDecisionInput(decisionId: string): InboxItemInput {
  return {
    kind: 'workstream-decision',
    source: { kind: 'workstream-decision', id: decisionId, workstreamId: 'ws1' },
    originalText: `Ship ${decisionId}?`,
    floor: null,
    blocked: false,
    informational: false,
    holdKey: `wsdec:ws1:${decisionId}`,
    directNotice: {
      channel: 'workstream-decision',
      request: { workstreamId: 'ws1', decisionId }
    }
  }
}

function askInput(): InboxItemInput {
  return {
    kind: 'workstream-escalation',
    source: { kind: 'workstream-escalation', id: 'ask_7' },
    originalText: 'The worker needs the staging password rotated.',
    floor: null,
    blocked: true,
    informational: false,
    holdKey: 'wsesc:ask_7',
    directNotice: {
      channel: 'delivery-service',
      request: {
        source: 'pending-ask',
        title: 'A worker needs you',
        body: 'Rotate the staging password',
        notificationId: 'ask-pending-ask_7'
      }
    }
  }
}

describe('direct delivery', () => {
  let directory: string

  beforeEach(() => {
    vi.useFakeTimers({ now: START })
    directory = mkdtempSync(join(tmpdir(), 'avatar-delivery-'))
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(directory, { recursive: true, force: true })
  })

  function hostHold(
    sendDecisionNow: (
      workstreamId: string,
      decisionId: string,
      note: string | null
    ) => Promise<boolean>
  ) {
    const file = new AvatarHeldItemsFile(() => directory)
    const dispatched: string[] = []
    const delivered: { itemId: string; reason: string }[] = []
    const delivery = createAvatarDirectDelivery({
      channels: {
        dispatch: (request) => {
          dispatched.push(request.notificationId ?? '')
          return { delivered: true }
        },
        native: () => true,
        sendDecisionNow
      },
      receipts: file,
      onDelivered: (item, reason) => delivered.push({ itemId: item.id, reason })
    })
    const hold = new AvatarHold({
      hostId: 'local',
      persistence: file,
      deliver: (item, reason) => delivery.deliverHeldItemDirect(item, reason),
      hasReceipt: (itemId) => file.has(itemId),
      warn: () => {}
    })
    return { hold, file, dispatched, delivered }
  }

  it('notifies once after a crash between moving an item to delivered-direct and its receipt', async () => {
    const crashed = hostHold(async () => true)
    crashed.hold.start()
    crashed.hold.setPresence({ avatarHostId: 'desktop', expiresAt: START + AVATAR_PRESENCE_TTL_MS })
    crashed.hold.offer(askInput())
    const [item] = crashed.file.listByState(['held'])
    crashed.file.transition([item.id], ['held'], (current) => ({
      ...current,
      state: 'delivered-direct'
    }))
    crashed.hold.dispose()

    const restarted = hostHold(async () => true)
    restarted.hold.start()
    await vi.advanceTimersByTimeAsync(0)
    const again = hostHold(async () => true)
    again.hold.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(restarted.dispatched).toEqual(['ask-pending-ask_7'])
    expect(again.dispatched).toEqual([])
  })

  it('retries a delivery whose channel is not ready, then never notifies a receipted item again', async () => {
    const { hold, file } = hostHold(async () => true)
    hold.offer(askInput())
    const [item] = file.listByState(['direct'])
    let ready = false
    let sent = 0
    const notify = async (): Promise<boolean> => {
      if (!ready) {
        return false
      }
      sent += 1
      return true
    }
    const receipt = { itemId: item.id, channel: 'delivery-service' as const, notificationId: 'n1' }

    expect(await notifyWithReceipt(file, receipt, notify)).toBe(false)
    ready = true
    expect(await notifyWithReceipt(file, receipt, notify)).toBe(true)
    expect(await notifyWithReceipt(file, receipt, notify)).toBe(true)

    expect(sent).toBe(1)
  })

  it('sends a held liaison decision at once at its deadline, saying the avatar did not get to it (SC-17)', async () => {
    const ledger = liaisonLedger([decision('dec_1')])
    const { hold, file, delivered } = hostHold(async (workstreamId, decisionId, note) => {
      await ledger.asks.sendNow(workstreamId, decisionId, note)
      return true
    })
    hold.start()
    hold.setPresence({
      avatarHostId: 'desktop',
      expiresAt: START + AVATAR_DELIVERY_DEADLINE_MS * 2
    })
    hold.offer(heldDecisionInput('dec_1'))

    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)

    expect(ledger.notices).toEqual([expect.objectContaining({ title: '1 decision needs you' })])
    expect(ledger.notices[0].body).toBe(`Ship dec_1?\n${AVATAR_LATE_NOTE}`)
    expect(ledger.record().decisions?.[0].sentAt).not.toBeNull()
    expect(ledger.timers.every((timer) => timer.cancelled)).toBe(true)
    const [item] = file.listByState(['delivered-direct'])
    expect(delivered).toEqual([{ itemId: item.id, reason: 'deadline' }])
  })

  it('sends a held liaison decision at once when the lease ends, with no late note', async () => {
    const ledger = liaisonLedger([decision('dec_1')])
    const { hold } = hostHold(async (workstreamId, decisionId, note) => {
      await ledger.asks.sendNow(workstreamId, decisionId, note)
      return true
    })
    hold.start()
    hold.setPresence({ avatarHostId: 'desktop', expiresAt: START + AVATAR_PRESENCE_TTL_MS })
    hold.offer(heldDecisionInput('dec_1'))

    await vi.advanceTimersByTimeAsync(AVATAR_PRESENCE_TTL_MS)

    expect(ledger.notices).toHaveLength(1)
    expect(ledger.notices[0].body).toBe('Ship dec_1?')
  })
})

describe('DecisionAsks.sendNow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends the batch already open for the workstream first, then the decision in its own batch', async () => {
    const ledger = liaisonLedger([decision('dec_open'), decision('dec_held')])
    const openBatch = ledger.asks.joinBatch('ws1')
    await ledger.mutate('ws1', (draft) => {
      const open = draft.decisions?.find((candidate) => candidate.id === 'dec_open')
      if (open) {
        open.batchId = openBatch
      }
    })

    await ledger.asks.sendNow('ws1', 'dec_held')

    expect(ledger.notices.map((notice) => notice.body)).toEqual([
      'Ship dec_open?',
      'Ship dec_held?'
    ])
    const held = ledger.record().decisions?.find((candidate) => candidate.id === 'dec_held')
    expect(held?.batchId).not.toBe(openBatch)
    expect(held?.sentAt).not.toBeNull()
  })

  it('sends at once after a restart left the decision in an unsent batch, and does nothing once sent', async () => {
    const ledger = liaisonLedger([decision('dec_1', { batchId: 'batch_before_restart' })])

    await ledger.asks.sendNow('ws1', 'dec_1')
    await ledger.asks.sendNow('ws1', 'dec_1')

    expect(ledger.notices).toHaveLength(1)
    expect(ledger.record().decisions?.[0].sentAt).not.toBeNull()
  })

  it('leaves a decision that no longer waits on the user alone', async () => {
    const ledger = liaisonLedger([decision('dec_1', { state: 'settled' })])

    await ledger.asks.sendNow('ws1', 'dec_1')

    expect(ledger.notices).toEqual([])
    expect(ledger.record().decisions?.[0].batchId).toBeNull()
  })
})

describe('AvatarPass delivery across a crash', () => {
  let directory: string
  const databases: AvatarDatabase[] = []
  const notificationOwners: RuntimeMobileNotificationController[] = []

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'avatar-pass-'))
  })
  afterEach(async () => {
    await Promise.all(notificationOwners.splice(0).map((owner) => owner.closeDismissals()))
    databases.splice(0).forEach((database) => database.close())
    rmSync(directory, { recursive: true, force: true })
  })

  /**
   * One process's pass over the avatar database on disk. The hold port stands in for the remote
   * hosts: each remote item answers its state from `remote`, `batched` by default, unless the
   * host is unreachable or never answers.
   */
  function passProcess(
    options: {
      remote?: Record<string, InboxItemState>
      remoteHost?: 'answers' | 'unreachable' | 'never'
      notify?: (notice: AvatarBatchNotice) => Promise<boolean>
      dismiss?: AvatarPassDeps['dismiss']
      ownerDirectory?: string
      now?: () => number
    } = {}
  ) {
    const ownerDirectory = options.ownerDirectory ?? directory
    const database = new AvatarDatabase(ownerDirectory)
    const stores = createAvatarStores(database, options.now)
    databases.push(database)
    const notices: AvatarBatchNotice[] = []
    const dismissed: string[] = []
    const remoteAsked: string[] = []
    const owner = new RuntimeMobileNotificationController()
    owner.configureDismissalStore(ownerDirectory)
    notificationOwners.push(owner)
    owner.onDispatched((event) => {
      if (event.type === 'dismiss') {
        dismissed.push(event.notificationId)
      }
    })
    const pass = new AvatarPass({
      stores,
      hold: {
        release: (itemIds) => {
          const remoteIds = itemIds.filter(
            (id) => stores.inbox.get(id)?.hostId !== AVATAR_LOCAL_HOST_ID
          )
          remoteAsked.push(...remoteIds)
          if (remoteIds.length > 0 && options.remoteHost === 'never') {
            return new Promise(() => {})
          }
          if (remoteIds.length > 0 && options.remoteHost === 'unreachable') {
            return Promise.reject(new Error('host unreachable'))
          }
          return Promise.resolve({
            items: remoteIds.map((itemId) => ({
              itemId,
              state: options.remote?.[itemId] ?? 'batched'
            }))
          })
        }
      },
      notify:
        options.notify ??
        (async (notice) => {
          notices.push(notice)
          owner.dispatch({
            type: 'notification',
            source: 'plugin',
            notificationId: notice.notificationId,
            title: 'Needs you',
            body: ''
          })
          return true
        }),
      dismiss: options.dismiss ?? owner.dismissSingleUse.bind(owner),
      warn: () => {}
    })
    return { stores, pass, notices, dismissed, remoteAsked, owner }
  }

  function heldItems(process: ReturnType<typeof passProcess>): { local: string; remote: string } {
    const local = process.stores.inbox.save(
      inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused' })
    )
    const remote = process.stores.inbox.save(
      inboxItem({
        kind: 'ask',
        holdKey: 'ask:remote:ask_1',
        hostId: REMOTE_HOST,
        remoteItemId: 'ritm_1'
      })
    )
    return { local: local.id, remote: remote.id }
  }

  function sendingBatchId(process: ReturnType<typeof passProcess>): string {
    const [batch] = process.stores.deliveries.listSendingBatches()
    if (batch === undefined) {
      throw new Error('no batch left sending')
    }
    return batch.batchId
  }

  const BATCH_SUMMARY = 'Two need you: the billing loop paused and an agent is asking'

  const CRASHES: [
    string,
    (itemIds: string[]) => Promise<{ batchId: string; shown: AvatarBatchNotice[] }>
  ][] = [
    [
      'after step 1, while a remote host is still confirming',
      async (itemIds) => {
        const crashed = passProcess({ remoteHost: 'never' })
        void crashed.pass.pass({ itemIds, summary: BATCH_SUMMARY })
        await vi.waitFor(() => expect(crashed.remoteAsked).toHaveLength(1))
        return { batchId: sendingBatchId(crashed), shown: crashed.notices }
      }
    ],
    [
      'after step 3, before the batch is marked sent',
      async (itemIds) => {
        const crashed = passProcess()
        vi.spyOn(crashed.stores.deliveries, 'markBatchSent').mockImplementationOnce(() => {
          throw new Error('process killed')
        })
        await expect(crashed.pass.pass({ itemIds, summary: BATCH_SUMMARY })).rejects.toThrow(
          'process killed'
        )
        return { batchId: sendingBatchId(crashed), shown: crashed.notices }
      }
    ],
    [
      'before step 4, while the notification is still dispatching',
      async (itemIds) => {
        const shown: AvatarBatchNotice[] = []
        const crashed = passProcess({
          notify: (notice) => {
            shown.push(notice)
            return new Promise(() => {})
          }
        })
        void crashed.pass.pass({ itemIds, summary: BATCH_SUMMARY })
        await vi.waitFor(() => expect(shown).toHaveLength(1))
        return { batchId: sendingBatchId(crashed), shown }
      }
    ]
  ]

  it.each(CRASHES)(
    'a crash %s restarts into one notification under the same id',
    async (_label, crash) => {
      const { local, remote } = heldItems(passProcess())

      const { batchId, shown } = await crash([local, remote])
      const restarted = passProcess()
      await restarted.pass.resumeSending()
      const again = passProcess()
      await again.pass.resumeSending()

      const notificationId = avatarBatchNotificationId(batchId)
      expect([...shown, ...restarted.notices].map((notice) => notice.notificationId)).toEqual(
        Array(shown.length + 1).fill(notificationId)
      )
      expect(restarted.notices).toEqual([
        expect.objectContaining({ notificationId, count: 2, summary: BATCH_SUMMARY })
      ])
      expect(restarted.remoteAsked).toEqual([remote])
      expect(restarted.stores.deliveries.getBatch(batchId)?.state).toBe('sent')
      for (const itemId of [local, remote]) {
        expect(restarted.stores.deliveries.receipt(itemId)).toMatchObject({
          channel: 'batch',
          notificationId
        })
      }
      expect(again.notices).toEqual([])
    }
  )

  it('drops a remote item its host already delivered directly, and one whose host is unreachable', async () => {
    const first = passProcess()
    const { local, remote } = heldItems(first)
    const offline = first.stores.inbox.save(
      inboxItem({
        kind: 'ask',
        holdKey: 'ask:other:ask_2',
        hostId: 'runtime:env-offline',
        remoteItemId: 'ritm_2'
      })
    ).id
    const process = passProcess({ remote: { [remote]: 'delivered-direct' } })
    const unreachable = passProcess({ remoteHost: 'unreachable' })

    const { batchId } = await process.pass.pass({ itemIds: [local, remote] })
    await unreachable.pass.pass({ itemIds: [offline] }).catch(() => undefined)

    expect(process.notices).toEqual([expect.objectContaining({ count: 1 })])
    expect(process.stores.deliveries.getBatch(batchId)?.itemIds).toEqual([local])
    expect(process.stores.inbox.get(remote)).toMatchObject({
      state: 'delivered-direct',
      batchId: null
    })
    expect(process.stores.deliveries.receipt(remote)).toBeNull()
    expect(unreachable.notices).toEqual([])
    expect(unreachable.stores.inbox.get(offline)).toMatchObject({ state: 'held', batchId: null })
  })

  function resolveItems({ inbox }: AvatarStores, ...ids: string[]): void {
    inbox.transition(ids, ['batched'], (item) => ({ ...item, state: 'resolved' }))
  }

  it.each([1, 2])(
    'upgrades a v%s store and persists only the exact owner and batch',
    async (version) => {
      const process = passProcess()
      const { local, remote } = heldItems(process)
      const { batchId } = await process.pass.pass({ itemIds: [local, remote] })
      const noticeId = avatarBatchNotificationId(batchId)
      resolveItems(process.stores, local)
      process.stores.database.write((db) => {
        db.exec('ALTER TABLE avatar_batches DROP COLUMN dismissal_confirmed_ms')
        if (version === 1) {
          db.exec('ALTER TABLE avatar_batches DROP COLUMN dismissed_ms')
          db.pragma('user_version = 1')
        } else {
          db.prepare('UPDATE avatar_batches SET dismissed_ms = ? WHERE batch_id = ?').run(
            START,
            batchId
          )
          db.pragma('user_version = 2')
        }
      })
      await process.owner.closeDismissals()
      process.stores.database.close()

      const other = passProcess({ ownerDirectory: join(directory, 'other-owner') })
      expect(await other.owner.dismissSingleUse(noticeId)).toBe(true)
      const migrated = passProcess()
      await migrated.pass.dismissResolved()
      expect(migrated.dismissed).toEqual([])
      expect(migrated.stores.deliveries.getBatch(batchId)?.itemIds).toEqual([local, remote])
      expect(migrated.stores.deliveries.receipt(remote)?.notificationId).toBe(noticeId)
      resolveItems(migrated.stores, remote)
      await Promise.all([migrated.pass.dismissResolved(), migrated.pass.dismissResolved()])
      expect(migrated.dismissed).toEqual([noticeId])
      expect(migrated.stores.deliveries.listUndismissedSentBatches()).toEqual([])
      if (version === 2) {
        expect(
          migrated.stores.database
            .connection()
            .prepare('SELECT dismissed_ms FROM avatar_batches WHERE batch_id = ?')
            .get(batchId)
        ).toEqual({ dismissed_ms: START })
      }
      await migrated.owner.closeDismissals()
      migrated.stores.database.close()

      const restarted = passProcess()
      await restarted.pass.dismissResolved()
      expect(restarted.dismissed).toEqual([])
      const fresh = restarted.stores.inbox.save(
        inboxItem({ kind: 'loop-paused', holdKey: 'loop:new:paused' })
      ).id
      const next = await restarted.pass.pass({ itemIds: [fresh] })
      resolveItems(restarted.stores, fresh)
      await restarted.pass.dismissResolved()
      expect(restarted.dismissed).toEqual([avatarBatchNotificationId(next.batchId)])
    }
  )

  it('recovers a persisted owner receipt if the batch commit failed', async () => {
    const process = passProcess()
    const { local } = heldItems(process)
    const { batchId } = await process.pass.pass({ itemIds: [local] })
    const noticeId = avatarBatchNotificationId(batchId)
    const delivered = process.owner.getMissedSince(0).find((event) => event.type === 'notification')
    if (
      delivered?.notificationId === undefined ||
      delivered.notificationSeq === undefined ||
      delivered.notificationEpoch === undefined
    ) {
      throw new Error('no owner notification identity')
    }
    const delivery = {
      notificationId: delivered.notificationId,
      notificationEpoch: delivered.notificationEpoch,
      notificationSeq: delivered.notificationSeq
    }
    process.stores.database.connection().exec(`
      CREATE TEMP TRIGGER refuse_avatar_dismissal BEFORE UPDATE OF dismissal_confirmed_ms ON avatar_batches
      BEGIN SELECT RAISE(ABORT, 'batch commit unavailable'); END;
    `)
    resolveItems(process.stores, local)
    const pending = process.pass.dismissResolved()
    await Promise.resolve()
    process.owner.configureDismissalStore(directory)
    expect(await process.owner.dismissSingleUse(noticeId)).toBe(true)
    await pending
    expect(process.dismissed).toEqual([noticeId])
    const dismissal = process.owner
      .getMissedSince(delivery.notificationSeq)
      .find((event) => event.type === 'dismiss')
    if (!dismissal) {
      throw new Error('no owner dismissal watermark')
    }
    expect(
      process.stores.deliveries.listUndismissedSentBatches().map((batch) => batch.batchId)
    ).toEqual([batchId])
    await process.owner.closeDismissals()
    process.stores.database.close()

    const restarted = passProcess()
    expect(
      restarted.owner.reconcileDismissedPushes([
        delivery,
        { ...delivery, notificationEpoch: 'different' },
        { ...delivery, notificationSeq: dismissal.notificationSeq + 1 },
        { ...delivery, notificationId: `${noticeId}-another` }
      ])
    ).toEqual([delivery])
    await restarted.pass.dismissResolved()
    expect(restarted.dismissed).toEqual([])
    expect(restarted.stores.deliveries.listUndismissedSentBatches()).toEqual([])
  })

  it('retries the same id after an owner write fails without committing a false dismissal', async () => {
    const path = join(directory, 'mobile-notification-dismissals.json')
    mkdirSync(path)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const process = passProcess()
      const { local } = heldItems(process)
      const { batchId } = await process.pass.pass({ itemIds: [local] })
      const noticeId = avatarBatchNotificationId(batchId)
      resolveItems(process.stores, local)
      await process.pass.dismissResolved()
      expect(process.dismissed).toEqual([noticeId])
      expect(
        process.stores.deliveries.listUndismissedSentBatches().map((batch) => batch.batchId)
      ).toEqual([batchId])
      await process.owner.closeDismissals()
      process.stores.database.close()
      rmSync(path, { recursive: true })

      const restarted = passProcess()
      await restarted.pass.dismissResolved()
      expect(restarted.dismissed).toEqual([noticeId])
      expect(restarted.stores.deliveries.listUndismissedSentBatches()).toEqual([])
    } finally {
      warning.mockRestore()
    }
  })

  it('does not confirm an in-flight or lost acknowledgement, and only starts one attempt at a time', async () => {
    const ack = Promise.withResolvers<boolean>()
    const started = Promise.withResolvers<string>()
    const calls: string[] = []
    const process = passProcess({
      dismiss: (id) => {
        calls.push(id)
        started.resolve(id)
        return ack.promise
      }
    })
    const { local } = heldItems(process)
    const { batchId } = await process.pass.pass({ itemIds: [local] })
    const noticeId = avatarBatchNotificationId(batchId)
    resolveItems(process.stores, local)
    const first = process.pass.dismissResolved()
    const concurrent = process.pass.dismissResolved()
    expect(await started.promise).toBe(noticeId)
    expect(calls).toEqual([noticeId])
    expect(
      process.stores.deliveries.listUndismissedSentBatches().map((batch) => batch.batchId)
    ).toEqual([batchId])
    ack.reject(new Error('acknowledgement lost'))
    await Promise.all([first, concurrent])
    await process.owner.closeDismissals()
    process.stores.database.close()

    const restarted = passProcess()
    await restarted.pass.dismissResolved()
    expect(restarted.dismissed).toEqual([noticeId])
    expect(restarted.stores.deliveries.listUndismissedSentBatches()).toEqual([])
  })

  it('dismisses a batch resolved during delivery only after the send receipt exists', async () => {
    const notify = Promise.withResolvers<boolean>()
    const dispatching = Promise.withResolvers<AvatarBatchNotice>()
    const process = passProcess({
      notify: (notice) => {
        dispatching.resolve(notice)
        return notify.promise
      }
    })
    const { local } = heldItems(process)
    const pass = process.pass.pass({ itemIds: [local] })
    const { notificationId } = await dispatching.promise
    resolveItems(process.stores, local)
    await process.pass.dismissResolved()
    expect(process.dismissed).toEqual([])
    notify.resolve(true)
    await pass
    await process.pass.dismissResolved()
    expect(process.dismissed).toEqual([notificationId])
  })

  it('does not dismiss a batch with no notice receipt or without exact resolved membership', async () => {
    const process = passProcess()
    const { local, remote } = heldItems(process)
    await process.pass.pass({ itemIds: [remote] })
    resolveItems(process.stores, remote)
    process.stores.inbox.transition([remote], ['resolved'], (item) => ({
      ...item,
      batchId: 'batch-different'
    }))
    await process.pass.dismissResolved()
    expect(process.dismissed).toEqual([])

    const another = passProcess({ remoteHost: 'unreachable' })
    const { batchId } = await another.pass.pass({ itemIds: [local] })
    // An unrelated delivery receipt cannot stand in for this batch's notice.
    another.stores.database.write((db) =>
      db
        .prepare('UPDATE avatar_deliveries SET notification_id = ? WHERE item_id = ?')
        .run('different-notice', local)
    )
    resolveItems(another.stores, local)
    const { remote: unreachable } = heldItems(another)
    const empty = await another.pass.pass({ itemIds: [unreachable] })
    expect(another.stores.deliveries.getBatch(empty.batchId)?.itemIds).toEqual([])
    await another.pass.dismissResolved()
    expect(another.dismissed).toEqual([])
    expect(
      another.stores.deliveries.listUndismissedSentBatches().map((batch) => batch.batchId)
    ).toContain(batchId)
  })

  it('does not retry beyond the existing retention window or delete the old batch', async () => {
    let now = START
    const process = passProcess({ now: () => now })
    const { local } = heldItems(process)
    const { batchId } = await process.pass.pass({ itemIds: [local] })
    resolveItems(process.stores, local)
    now += AVATAR_RESOLVED_ITEM_RETENTION_MS + 1
    await process.pass.dismissResolved()
    expect(process.dismissed).toEqual([])
    expect(process.stores.deliveries.getBatch(batchId)?.itemIds).toEqual([local])
  })
})
