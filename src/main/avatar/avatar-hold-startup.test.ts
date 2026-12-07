import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AVATAR_BLOCKED_DEADLINE_MS,
  AVATAR_DELIVERY_DEADLINE_MS
} from '../../shared/avatar/avatar-types'
import {
  setWorkstreamDecisions,
  type WorkstreamDecisions
} from '../fork-workstreams/workstream-decisions'
import type * as NotificationDeliveryService from '../notifications/notification-delivery-service'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { AvatarDatabase } from './avatar-database'
import { AVATAR_LATE_NOTE, avatarItemNotificationId } from './avatar-direct-delivery'
import { setAvatarHold } from './avatar-hold'
import { startAvatarHold } from './avatar-hold-startup'
import { decisionOfferInput, heimdallEscalationOfferInput } from './avatar-offer-inputs'
import { createAvatarStores } from './avatar-stores'

const boundary = vi.hoisted(() => {
  const dispatched: {
    title?: string
    body?: string
    source?: string
    notificationId?: string
  }[] = []
  const quit: (() => void)[] = []
  return { dispatched, quit }
})

vi.mock('electron', () => ({
  app: {
    once: (event: string, handler: () => void) => {
      if (event === 'will-quit') {
        boundary.quit.push(handler)
      }
    }
  },
  Notification: { isSupported: () => true }
}))
vi.mock('../notifications/notification-delivery-service', async (importOriginal) => ({
  ...(await importOriginal<typeof NotificationDeliveryService>()),
  getActiveNotificationDeliveryService: () => ({
    dispatch: (request: (typeof boundary.dispatched)[number]) => {
      boundary.dispatched.push(request)
      return { delivered: true }
    }
  })
}))
// the remote-release port builds a dispatcher; only the avatar handlers need to load for that
vi.mock('../runtime/rpc/methods', async () => ({
  ALL_RPC_METHODS: (await import('../runtime/rpc/methods/avatar')).AVATAR_METHODS
}))

const START = Date.UTC(2026, 11, 5, 9, 0, 0)

/** The desktop's hold as startup builds it, with a live lease that outlasts every deadline. */
function desktopHold() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the desktop hold reads only getRuntimeId, and only to release on paired hosts, which this test has none of.
  const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the desktop hold's native channel reads only notification settings; the delivery-service channel this test uses reads none.
  const store = { getSettings: () => ({ notifications: null }) } as unknown as Store
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const hold = startAvatarHold(runtime, store, {
    stores,
    userDataPath: '/nonexistent/avatar-hold-startup-test',
    isServeMode: false
  })
  hold.setPresence({ avatarHostId: 'desktop', expiresAt: START + AVATAR_DELIVERY_DEADLINE_MS * 2 })
  return { hold, stores }
}

describe('the desktop hold at an item deadline', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    for (const handler of boundary.quit.splice(0)) {
      handler()
    }
    boundary.dispatched.length = 0
    setWorkstreamDecisions(null)
    setAvatarHold(null)
    vi.useRealTimers()
  })

  it("notifies a held owner escalation, saying the avatar didn't get to it, and logs delivered-direct", async () => {
    const { hold, stores } = desktopHold()
    hold.offer(
      heimdallEscalationOfferInput(
        { watcherId: 'w1', entryId: 'e1', repoId: 'repo-web', worktreeId: null },
        'the owner gave up on PR #418'
      )
    )
    const [item] = stores.inbox.listByState(['held'])

    await vi.advanceTimersByTimeAsync(AVATAR_BLOCKED_DEADLINE_MS)

    expect(boundary.dispatched).toEqual([
      expect.objectContaining({
        source: 'avatar',
        notificationId: avatarItemNotificationId(item.id),
        title: 'A watcher needs you',
        body: `the owner gave up on PR #418\n${AVATAR_LATE_NOTE}`
      })
    ])
    expect(stores.inbox.get(item.id)?.state).toBe('delivered-direct')
    expect(stores.deliveries.receipt(item.id)).toEqual(
      expect.objectContaining({ notificationId: avatarItemNotificationId(item.id) })
    )
    expect(stores.log.list({}).filter((entry) => entry.kind === 'delivered-direct')).toEqual([
      expect.objectContaining({
        body: { itemId: item.id, itemKind: 'heimdall-escalation', reason: 'deadline' }
      })
    ])
  })

  it('sends a held liaison decision at its deadline and logs that it did (SC-17)', async () => {
    const sent: { workstreamId: string; decisionId: string; note: string | null }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: direct delivery reaches the ledger only through asks.sendNow.
    const decisions = {
      asks: {
        sendNow: async (workstreamId: string, decisionId: string, note: string | null) => {
          sent.push({ workstreamId, decisionId, note })
          return true
        }
      }
    } as unknown as WorkstreamDecisions
    setWorkstreamDecisions(decisions)
    const { hold, stores } = desktopHold()
    hold.offer(
      decisionOfferInput({
        workstreamId: 'acme-412',
        worktreeId: 'repo-web::/work/web',
        decision: {
          id: 'dec_8',
          floor: null,
          source: { kind: 'orchestrator', workerSessionId: null, requestId: null }
        },
        question: 'Add decimal.js to web?',
        canMove: true
      })
    )
    const [item] = stores.inbox.listByState(['held'])

    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS - 1)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)

    expect(sent).toEqual([
      { workstreamId: 'acme-412', decisionId: 'dec_8', note: AVATAR_LATE_NOTE }
    ])
    expect(stores.log.list({}).filter((entry) => entry.kind === 'delivered-direct')).toEqual([
      expect.objectContaining({
        body: { itemId: item.id, itemKind: 'workstream-decision', reason: 'deadline' }
      })
    ])
  })

  it.each([
    ['throws', 'throw'],
    ['leaves it unsent', 'unsent']
  ] as const)(
    'writes no receipt when sending a held decision %s, and sends it once on the retry',
    async (_label, failure) => {
      const attempts: string[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: direct delivery reaches the ledger only through asks.sendNow.
      const decisions = {
        asks: {
          sendNow: async (_workstreamId: string, decisionId: string) => {
            attempts.push(decisionId)
            if (attempts.length > 1) {
              return true
            }
            if (failure === 'throw') {
              throw new Error('workstream store unavailable')
            }
            return false
          }
        }
      } as unknown as WorkstreamDecisions
      setWorkstreamDecisions(decisions)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { hold, stores } = desktopHold()
      hold.offer(
        decisionOfferInput({
          workstreamId: 'acme-412',
          worktreeId: 'repo-web::/work/web',
          decision: {
            id: 'dec_9',
            floor: null,
            source: { kind: 'orchestrator', workerSessionId: null, requestId: null }
          },
          question: 'Bump the lockfile?',
          canMove: true
        })
      )
      const [item] = stores.inbox.listByState(['held'])

      await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)
      expect(attempts).toEqual(['dec_9'])
      expect(stores.deliveries.receipt(item.id)).toBeNull()

      // the hold's retry interval
      await vi.advanceTimersByTimeAsync(30_000)

      expect(attempts).toEqual(['dec_9', 'dec_9'])
      expect(stores.deliveries.receipt(item.id)).not.toBeNull()
      expect(stores.log.list({}).filter((entry) => entry.kind === 'delivered-direct')).toHaveLength(
        1
      )
      warn.mockRestore()
    }
  )
})
