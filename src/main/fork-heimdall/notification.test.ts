import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_PRESENCE_TTL_MS } from '../../shared/avatar/avatar-types'
import type { WatcherDetail } from '../../shared/fork-heimdall/fleet-types'
import type {
  KernelAction,
  LedgerEntry,
  TerminalEntry
} from '../../shared/fork-heimdall/ledger-types'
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
  notifyWatcherApproval,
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

describe('what a watcher offers the avatar', () => {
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

  const planAction = {
    capability: 'plan',
    visibility: 'local',
    recovery: 'replay-safe',
    contentIdentity: 'content-1',
    evidenceKey: 'evidence-1',
    digest: 'digest-1',
    approvalRequired: true
  } as const

  it.each<[string, KernelAction, string]>([
    [
      'the wording of a requirement approval',
      {
        ...planAction,
        kind: 'approve-requirements',
        proposalId: 'proposal-1',
        baseRevision: 0,
        summary: '1 requirements\nR1 deliver: Add an export command',
        reducedIds: []
      },
      '1 requirements\nR1 deliver: Add an export command'
    ],
    [
      'the gap of a plan approval',
      {
        ...planAction,
        kind: 'activate-plan',
        revisionId: 'revision-1',
        uncoveredRequirementIds: ['R4', 'R5']
      },
      'No task is planned for R4, R5.'
    ],
    [
      'the findings of an ownership approval',
      {
        ...planAction,
        kind: 'approve-ownership',
        target: { kind: 'revision', id: 'revision-1' },
        summary: 'export: writes the export file a second way',
        writers: ['src/export.ts']
      },
      'Existing implementation: src/export.ts\nexport: writes the export file a second way'
    ],
    [
      'the gaps of one more correction',
      {
        capability: 'plan',
        visibility: 'local',
        contentIdentity: 'content-1',
        evidenceKey: 'plan-repair:revision-1:2',
        approvalRequired: true,
        kind: 'dispatch-planner',
        revisionNumber: 1,
        reason: 'replan-after-block',
        plannerMode: 'repair',
        repairOrdinal: 2,
        repairRevisionId: 'revision-1',
        unmetRequirementIds: ['R2'],
        attemptedTaskKeys: ['one-id'],
        summary: 'Already applied: one-id.'
      },
      'Still not met: R2.\nAlready applied: one-id.'
    ],
    [
      'what approving a suspended task confirms',
      {
        capability: 'implement',
        visibility: 'local',
        recovery: 'replay-safe',
        contentIdentity: 'content-1',
        evidenceKey: 'wait-1:worker-not-stopped',
        approvalRequired: true,
        kind: 'resume-suspended-task',
        revisionId: 'revision-1',
        taskKey: 'client',
        operationId: 'wait-1',
        providerTaskKey: 'server',
        problem: 'worker-not-stopped',
        requiredPaths: ['src/server.ts'],
        requestReason: 'The client calls it.'
      },
      [
        'Task client waits for task server.',
        'Its earlier worker may still be running, and the host could not confirm that it ended.',
        "Close that worker's session first. Approving confirms that it has ended.",
        'Files it needs: src/server.ts',
        'Reason the worker gave: The client calls it.'
      ].join('\n')
    ]
  ])('carries %s on the item, where the phone approves it', (_, action, context) => {
    const stores = installHold(true)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a held approval never reads the store.
    notifyWatcherApproval(store as never, enrollment, action, 'escalation-1')

    expect(stores.inbox.listByState(['held'])).toEqual([
      expect.objectContaining({ kind: 'heimdall-approval', context })
    ])
  })

  it('is recorded as an update the avatar never holds, and neither the owner nor the mirror notifies', () => {
    const stores = installHold(true)

    offerWatcherTerminal(enrollment, ownerTerminal)
    mirrorTransition()

    expect(stores.inbox.listByState(['held'])).toEqual([])
    expect(stores.inbox.listByState(['direct'])).toEqual([
      expect.objectContaining({
        kind: 'finished',
        blocked: false,
        informational: true,
        directNotice: null,
        holdKey: 'heimdall:watcher-1:terminal-1',
        title: 'Watcher reached a terminal state'
      })
    ])
    expect(deliverNativeNotification).not.toHaveBeenCalled()
  })

  it.each([
    ['no avatar', null],
    ['no lease', false]
  ] as const)('with %s, neither the owner nor the mirror notifies', (_, lease) => {
    if (lease !== null) {
      installHold(lease)
    }

    offerWatcherTerminal(enrollment, ownerTerminal)
    mirrorTransition()

    expect(deliverNativeNotification).not.toHaveBeenCalled()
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
