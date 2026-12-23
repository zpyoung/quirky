import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_PRESENCE_TTL_MS,
  type InboxItemInput,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { createAvatarDirectDelivery, notifyWithReceipt } from './avatar-direct-delivery'
import { AvatarDatabase } from './avatar-database'
import { REMOTE_HOST, inboxItem } from './avatar-gate.test-fixture'
import { AvatarHold } from './avatar-hold'
import { AvatarHeldItemsFile } from './avatar-hold-persistence'
import { AvatarPass, avatarBatchNotificationId, type AvatarBatchNotice } from './avatar-pass'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { createAvatarStores } from './avatar-stores'
import { askOfferInput, finishedTurnOfferInput, decisionOfferInput } from './avatar-offer-inputs'
import { countNeedsYou, needsYouItemView } from '../../shared/needs-you/needs-you-types'

const START = Date.UTC(2026, 11, 4, 12, 0, 0)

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
})

describe('AvatarPass delivery across a crash', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'avatar-pass-'))
  })
  afterEach(() => {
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
    } = {}
  ) {
    const stores = createAvatarStores(new AvatarDatabase(directory))
    const notices: AvatarBatchNotice[] = []
    const dismissed: string[] = []
    const remoteAsked: string[] = []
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
          return true
        }),
      dismiss: (notificationId) => dismissed.push(notificationId),
      warn: () => {}
    })
    return { stores, pass, notices, dismissed, remoteAsked }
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

  it.each(['agent-session', 'terminal'] as const)(
    'does not turn a held %s report into a needs-you notification',
    async (sourceKind) => {
      const process = passProcess()
      const update = process.stores.inbox.save(
        inboxItem({
          kind: 'finished',
          source: { kind: sourceKind, id: 'agent-1' },
          holdKey: `report:${sourceKind}`
        })
      )

      await expect(process.pass.pass({ itemIds: [update.id] })).rejects.toMatchObject({
        code: 'avatar_verb_refused'
      })

      expect(process.notices).toEqual([])
      expect(process.stores.deliveries.listSendingBatches()).toEqual([])
      expect(process.stores.deliveries.receipt(update.id)).toBeNull()
      expect(process.stores.inbox.get(update.id)?.state).toBe('held')
    }
  )

  it('counts genuine questions, including nonblocking decisions, but not a terminal report', async () => {
    const process = passProcess()
    const report = process.stores.inbox.save(
      inboxItem(
        finishedTurnOfferInput({
          terminalHandle: 'term-shopscout',
          paneKey: 'tab:11111111-1111-4111-8111-111111111111',
          workspaceId: 'folder:shopscout',
          turnId: 'report-1',
          lastAssistantMessage: 'The import is ready to try.'
        })
      )
    )
    const ask = process.stores.inbox.save(
      inboxItem(
        askOfferInput({
          hostId: AVATAR_LOCAL_HOST_ID,
          askId: 'ask-source',
          worktreeId: 'folder:shopscout',
          paneKey: null,
          spec: {
            questions: [
              {
                id: 'source',
                type: 'select',
                question: 'Which source should the next import use?',
                options: [
                  { value: 'google', label: 'Google Shopping' },
                  { value: 'manual', label: 'Manual upload' }
                ]
              }
            ]
          }
        })
      )
    )
    const decision = process.stores.inbox.save(
      inboxItem(
        decisionOfferInput({
          workstreamId: 'ws-shopscout',
          worktreeId: 'folder:shopscout',
          question: 'Should the next import include archived products?',
          canMove: true,
          decision: {
            id: 'decision-archived',
            floor: null,
            source: { kind: 'liaison', workerSessionId: null, requestId: null },
            options: [
              { id: 'include', label: 'Include archived products' },
              { id: 'exclude', label: 'Exclude archived products' }
            ]
          }
        })
      )
    )

    const { batchId } = await process.pass.pass({ itemIds: [report.id, ask.id, decision.id] })

    expect(process.notices).toEqual([expect.objectContaining({ count: 2 })])
    expect(process.stores.deliveries.getBatch(batchId)?.itemIds).toEqual([ask.id, decision.id])
    const waiting = process.stores.inbox.listByState(['batched'])
    expect(countNeedsYou(waiting.map(needsYouItemView))).toBe(2)
    expect(process.stores.inbox.get(ask.id)).toMatchObject({
      state: 'batched',
      answerOptions: ask.answerOptions,
      settledBy: null
    })
    expect(process.stores.inbox.get(decision.id)).toMatchObject({
      state: 'batched',
      blocked: false,
      answerOptions: decision.answerOptions,
      settledBy: null
    })
    expect(process.stores.deliveries.receipt(report.id)).toBeNull()
    expect(process.stores.inbox.get(report.id)?.state).toBe('held')
  })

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

  it('dismisses a batch notification once, after every item in it resolves', async () => {
    const process = passProcess()
    const { local, remote } = heldItems(process)
    const { batchId } = await process.pass.pass({ itemIds: [local, remote] })
    const resolve = (itemId: string) =>
      process.stores.inbox.transition([itemId], ['batched'], (item) => ({
        ...item,
        state: 'resolved'
      }))

    resolve(local)
    process.pass.dismissResolved()
    expect(process.dismissed).toEqual([])

    resolve(remote)
    process.pass.dismissResolved()
    process.pass.dismissResolved()
    expect(process.dismissed).toEqual([avatarBatchNotificationId(batchId)])
  })
})
