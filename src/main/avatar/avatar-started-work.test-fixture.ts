import { afterEach, beforeEach, vi } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import {
  AVATAR_DELIVERY_DEADLINE_MS,
  type InboxBatch,
  type InboxItem
} from '../../shared/avatar/avatar-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { sendAvatarAgentMessage } from './avatar-agent-send'
import { endAvatarChatReportWait, pendingAvatarChatReport } from './avatar-chat-follow-up'
import { AvatarHold, setAvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { AvatarInbox, readAvatarState } from './avatar-inbox'
import { fakeHost, rootSubmission, running, runningTurn } from './avatar-runtime.test-fixture'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import { offerAvatarTurnCompletion, setAvatarStartedTargets } from './avatar-started-work'

export const NOW = Date.UTC(2026, 11, 22, 12)
export const WORKSPACE = 'folder:shopscout'
export const SESSION = 'chat-shopscout'
const TARGET = { kind: 'worktree', id: WORKSPACE, hostId: LOCAL_EXECUTION_HOST_ID } as const
export const HOLD_KEY = `session:${SESSION}:turn-report`

export function completion(
  overrides: Partial<
    Extract<AgentSessionTurnCompletionEvent, { type: 'completion' }>['completion']
  > = {}
): Extract<AgentSessionTurnCompletionEvent, { type: 'completion' }> {
  return {
    type: 'completion',
    completion: {
      sessionId: SESSION,
      turnId: 'turn-report',
      scope: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        workspaceId: WORKSPACE,
        workspaceKind: 'folder',
        wslDistro: null
      },
      outcome: 'success',
      completedAt: NOW,
      ...overrides
    }
  }
}

export function reportRow(messageId: string, turnId = 'turn-report') {
  return {
    ...runningTurn(turnId, agentJournalSubmissionKey(messageId), 2),
    body: {
      kind: 'turn' as const,
      turnId,
      state: 'completed' as const,
      outcome: 'success' as const,
      userItemId: agentJournalSubmissionKey(messageId),
      completedAt: Date.now()
    }
  }
}

async function setup() {
  const avatar = await running({ now: Date.now })
  const { stores } = avatar
  const worker = fakeHost()
  const delivered: InboxItem[] = []
  const persistence = createInboxStoreHoldPersistence(stores.inbox)
  const hold = new AvatarHold({
    hostId: LOCAL_EXECUTION_HOST_ID,
    persistence,
    deliver: async (item) => {
      delivered.push(item)
      return true
    },
    hasReceipt: () => false
  })
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: LOCAL_EXECUTION_HOST_ID })
  const woken: InboxBatch[] = []
  let acceptsWake = true
  const inbox = new AvatarInbox({
    stores,
    wake: (batch) => {
      if (!acceptsWake) {
        return false
      }
      woken.push(batch)
      return avatar.runtime.wake(batch)
    }
  })
  hold.onItem((item) => inbox.add(item))
  setAvatarHold(hold)
  setNeedsYouLedger(ledger)
  setAvatarStartedTargets(stores.targets)
  setAvatarSessionIdProvider(() => avatar.runtime.currentSessionId())
  stores.targets.touch({ ...TARGET, repoId: null })
  hold.setPresence({
    avatarHostId: 'avatar-host',
    expiresAt: NOW + 2 * AVATAR_DELIVERY_DEADLINE_MS
  })
  const message = async (operationId?: string) => {
    await sendAvatarAgentMessage(
      { host: async () => worker.host, avatarSessionId: () => avatar.runtime.currentSessionId() },
      SESSION,
      'Fix the conflict and report back.',
      operationId
    )
    const messageId = worker.sent.at(-1)!.clientMessageId
    worker.journal.submissions = [
      rootSubmission('worker-prompt', {
        clientMessageId: messageId,
        origin: 'host',
        source: { kind: 'agent' },
        submittedAt: Date.now()
      })
    ]
    worker.journal.items = [reportRow(messageId)]
  }
  await message()
  return {
    avatar,
    worker,
    stores,
    hold,
    ledger,
    inbox,
    woken,
    delivered,
    message,
    failWake: () => {
      acceptsWake = false
    },
    report: (event = completion()) => offerAvatarTurnCompletion(event, async () => worker.journal),
    item: () => stores.inbox.findByHoldKey(HOLD_KEY, ['held', 'resolved', 'delivered-direct']),
    state: () => readAvatarState(avatar.runtime.state(), stores.inbox),
    dispose: () => {
      avatar.runtime.dispose()
      inbox.dispose()
      ledger.dispose()
      hold.dispose()
      stores.database.close()
    }
  }
}

export let rig: Awaited<ReturnType<typeof setup>>

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  rig = await setup()
})

afterEach(() => {
  const wait = pendingAvatarChatReport(SESSION)
  if (wait !== null) {
    endAvatarChatReportWait(wait)
  }
  setAvatarStartedTargets(null)
  setAvatarSessionIdProvider(null)
  setNeedsYouLedger(null)
  setAvatarHold(null)
  rig.dispose()
  vi.useRealTimers()
})
