import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_PRESENCE_TTL_MS } from '../../shared/avatar/avatar-types'
import type { WatcherDetail } from '../../shared/fork-heimdall/fleet-types'
import type { LedgerEntry, TerminalEntry } from '../../shared/fork-heimdall/ledger-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { OBJECTIVE_BAR_REACHED_PREDICATE_ID } from '../../shared/fork-heimdall-objective/stop-policy'
import {
  HOSTED_REVIEW_LIFECYCLE_CLOSED_PREDICATE_ID,
  hostedReviewTerminalReason
} from '../../shared/fork-hosted-review-sitter/stop-policy'
import { AvatarDatabase } from '../avatar/avatar-database'
import { AvatarHold, setAvatarHold } from '../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../avatar/avatar-hold-persistence'
import { createAvatarStores } from '../avatar/avatar-stores'
import {
  deriveWatcherNotificationTransitions,
  notifyWatcherDetailTransition,
  offerWatcherTerminal,
  watcherTerminalOutcome
} from './notification'

const { deliverNativeNotification } = vi.hoisted(() => ({ deliverNativeNotification: vi.fn() }))
vi.mock('electron', () => ({ Notification: { isSupported: () => true } }))
vi.mock('../ipc/native-notification-delivery', () => ({ deliverNativeNotification }))

function detail(
  entries: LedgerEntry[],
  options: {
    contact?: 'live' | 'unverifiable'
    state?: 'watching' | 'terminal'
    reason?: string
  } = {}
): WatcherDetail {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of WatcherFleetEntry; omits ownerFence/readOnlyReason/capabilityNotes/paused, which deriveWatcherNotificationTransitions never reads.
  return {
    watcher: {
      target: { watcherId: 'watcher-1', connectionId: 'runtime-1', pairingRevision: 1 },
      contact: options.contact ?? 'live',
      observedAtMs: 10,
      entry: {
        enrollment: {
          watcherId: 'watcher-1',
          repoId: 'repo-1',
          worktreeId: 'worktree-1',
          workspacePath: '/workspace',
          terminalAtMs: options.state === 'terminal' ? 10 : null
        },
        status: {
          state: options.state ?? 'watching',
          reason: options.reason ?? null
        }
      }
    },
    ledger: { watcherId: 'watcher-1', entries },
    traces: [],
    workers: []
  } as unknown as WatcherDetail
}

const approval: LedgerEntry = {
  eventId: 'approval-request',
  watcherId: 'watcher-1',
  atMs: 9,
  origin: 'owner',
  class: 'fact',
  kind: 'escalation',
  escalationId: 'approval-1',
  escalationKind: 'awaiting-approval',
  status: 'open',
  foldCount: 1,
  approvalScope: {
    actionKind: 'merge',
    contentIdentity: 'head-1',
    evidenceKey: 'checks-1'
  }
}

const terminal: LedgerEntry = {
  eventId: 'terminal-1',
  watcherId: 'watcher-1',
  atMs: 10,
  origin: 'owner',
  class: 'fact',
  kind: 'terminal',
  state: 'merged',
  reason: 'completed'
}

describe('Heimdall notification transitions', () => {
  it('derives only new live approval and terminal transitions', () => {
    const previous = detail([])
    const next = detail([approval, terminal], { state: 'terminal' })

    expect(deriveWatcherNotificationTransitions(previous, next, 'live')).toMatchObject([
      {
        title: 'Watcher approval requested',
        body: 'merge is waiting for approval',
        notificationId: 'approval:approval-request'
      },
      {
        title: 'Watcher reached a terminal state',
        body: 'merged: completed',
        notificationId: 'terminal:terminal-1'
      }
    ])
    expect(deriveWatcherNotificationTransitions(next, next, 'live')).toEqual([])
  })

  it('suppresses seed, replay, and contact-loss publications', () => {
    const previous = detail([])
    const next = detail([approval, terminal], { state: 'terminal' })

    expect(deriveWatcherNotificationTransitions(null, next, 'seed')).toEqual([])
    expect(deriveWatcherNotificationTransitions(previous, next, 'replay')).toEqual([])
    expect(
      deriveWatcherNotificationTransitions(
        previous,
        detail([approval], { contact: 'unverifiable' }),
        'live'
      )
    ).toEqual([])
  })
})

describe('a watcher terminal state and the avatar', () => {
  // the owner's ledger entry and the paired desktop's mirrored detail name the same terminal event
  const ownerTerminal: TerminalEntry = {
    eventId: 'terminal-1',
    watcherId: 'watcher-1',
    atMs: 10,
    origin: 'owner',
    class: 'fact',
    kind: 'terminal',
    state: OBJECTIVE_BAR_REACHED_PREDICATE_ID,
    reason: 'merged landing bar reached'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double; offerWatcherTerminal reads only the ids, workspacePath and repoId.
  const enrollment = {
    watcherId: 'watcher-1',
    repoId: 'repo-1',
    worktreeId: 'worktree-1',
    workspacePath: '/workspace'
  } as WatcherEnrollment
  const store = { getSettings: () => ({ notifications: { enabled: true } }) }
  const mirrorTransition = (): void =>
    notifyWatcherDetailTransition(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notifyWatcher reads only notifications.enabled before delegating to the mocked delivery.
      store as never,
      detail([]),
      detail([ownerTerminal], { state: 'terminal' }),
      'live'
    )

  function installHold(withLease: boolean) {
    const stores = createAvatarStores(new AvatarDatabase(':memory:'))
    const hold = new AvatarHold({
      hostId: 'local',
      persistence: createInboxStoreHoldPersistence(stores.inbox),
      deliver: async () => true,
      hasReceipt: () => false,
      warn: () => {}
    })
    hold.start()
    if (withLease) {
      hold.setPresence({ avatarHostId: 'desktop', expiresAt: Date.now() + AVATAR_PRESENCE_TTL_MS })
    }
    setAvatarHold(hold)
    return stores
  }

  beforeEach(() => {
    vi.useFakeTimers()
    deliverNativeNotification.mockReset()
  })
  afterEach(() => {
    setAvatarHold(null)
    vi.useRealTimers()
  })

  it('is held with a live lease, so neither the owner nor the mirror notifies', () => {
    const stores = installHold(true)

    offerWatcherTerminal(enrollment, ownerTerminal)
    mirrorTransition()

    expect(stores.inbox.listByState(['held'])).toEqual([
      expect.objectContaining({
        kind: 'finished',
        blocked: false,
        floor: null,
        holdKey: 'heimdall:watcher-1:terminal-1',
        directNotice: {
          channel: 'native',
          request: expect.objectContaining({
            notificationId: 'heimdall:terminal:terminal-1',
            worktreeId: 'worktree-1',
            title: 'Watcher reached a terminal state'
          })
        }
      })
    ])
    expect(deliverNativeNotification).not.toHaveBeenCalled()
  })

  it.each([
    ['no avatar', null],
    ['no lease', false]
  ] as const)('with %s, the owner sends nothing and the mirror notifies as today', (_, lease) => {
    if (lease !== null) {
      installHold(lease)
    }

    offerWatcherTerminal(enrollment, ownerTerminal)
    expect(deliverNativeNotification).not.toHaveBeenCalled()
    mirrorTransition()

    expect(deliverNativeNotification).toHaveBeenCalledTimes(1)
    expect(deliverNativeNotification.mock.calls[0][0]).toMatchObject({
      notificationId: 'heimdall:terminal:terminal-1'
    })
  })

  it.each([
    [OBJECTIVE_BAR_REACHED_PREDICATE_ID, 'merged landing bar reached', 'finished'],
    [HOSTED_REVIEW_LIFECYCLE_CLOSED_PREDICATE_ID, hostedReviewTerminalReason('merged'), 'finished'],
    [HOSTED_REVIEW_LIFECYCLE_CLOSED_PREDICATE_ID, hostedReviewTerminalReason('closed'), 'failed'],
    ['workspace-removed', 'Workspace removed from Quirky', 'failed']
  ])('reads %s (%s) as %s', (state, reason, outcome) => {
    expect(watcherTerminalOutcome({ state, reason })).toBe(outcome)
  })
})
