import { expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations-types'
import { AvatarDatabase } from './avatar-database'
import { AvatarHold, setAvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { offerAvatarAutomationRun, offerFailedAvatarTurn } from './avatar-started-work'
import { createAvatarStores } from './avatar-stores'

const WORKSPACE = 'repo::/work/avatar-owned'
const run: AutomationRun = {
  id: 'run-avatar',
  automationId: 'auto-avatar',
  title: 'Nightly check',
  scheduledFor: 1,
  status: 'dispatch_failed',
  trigger: 'scheduled',
  workspaceId: WORKSPACE,
  sessionKind: 'terminal',
  chatSessionId: null,
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: 'No terminal available',
  startedAt: null,
  dispatchedAt: null,
  createdAt: 1
}

function recordFailedTurn(workspaceId: string): void {
  offerFailedAvatarTurn({
    type: 'completion',
    completion: {
      scope: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId,
        workspaceKind: 'git-worktree'
      },
      sessionId: 'agent-1',
      turnId: 'turn-1',
      outcome: 'failure',
      completedAt: 1
    }
  })
}

it('offers automation and turn failures matching the active paired avatar lease only', () => {
  const { database, inbox } = createAvatarStores(new AvatarDatabase(':memory:'))
  let now = 1
  const hold = new AvatarHold({
    hostId: 'local',
    persistence: createInboxStoreHoldPersistence(inbox),
    deliver: async () => true,
    hasReceipt: () => false,
    now: () => now,
    setTimer: () => () => undefined
  })
  setAvatarHold(hold)
  try {
    hold.setPresence({
      avatarHostId: 'desktop',
      holderDeviceId: 'paired-desktop',
      expiresAt: 1000,
      trackedWork: [
        { kind: 'automation', id: 'auto-avatar' },
        { kind: 'worktree', id: WORKSPACE }
      ]
    })
    offerAvatarAutomationRun({ ...run, automationId: 'auto-other', id: 'run-other' })
    recordFailedTurn('repo::/work/other')
    expect(inbox.listByState(['held', 'direct'])).toEqual([])

    offerAvatarAutomationRun(run)
    recordFailedTurn(WORKSPACE)
    expect(inbox.listByState(['held'])).toMatchObject([
      { kind: 'failed', source: { kind: 'automation', id: 'auto-avatar' } }
    ])
    expect(inbox.listByState(['direct'])).toMatchObject([
      {
        kind: 'failed',
        informational: true,
        source: { kind: 'agent-session', worktreeId: WORKSPACE }
      }
    ])

    now = 1001
    offerAvatarAutomationRun({ ...run, id: 'run-after-lease' })
    expect(inbox.listByState(['held', 'direct'])).toHaveLength(2)
  } finally {
    setAvatarHold(null)
    hold.dispose()
    database.close()
  }
})
