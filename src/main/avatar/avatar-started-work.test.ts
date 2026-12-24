import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import {
  AVATAR_BATCH_WINDOW_MS,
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
import { AvatarInbox, freshenInboxBatch, readAvatarState } from './avatar-inbox'
import { AvatarPass } from './avatar-pass'
import {
  fakeHost,
  rootSubmission,
  running,
  runningTurn,
  userRow
} from './avatar-runtime.test-fixture'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import {
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  createGateHarness,
  SESSION_ID,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { offerAvatarTurnCompletion, setAvatarStartedTargets } from './avatar-started-work'

const NOW = Date.UTC(2026, 11, 22, 12)
const WORKSPACE = 'folder:shopscout'
const SESSION = 'chat-shopscout'
const TARGET = { kind: 'worktree', id: WORKSPACE, hostId: LOCAL_EXECUTION_HOST_ID } as const
const HOLD_KEY = `session:${SESSION}:turn-report`

function completion(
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

function reportRow(messageId: string, turnId = 'turn-report') {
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

let rig: Awaited<ReturnType<typeof setup>>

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

describe('avatar follow-up when an agent reports', () => {
  it('wakes without a user message, once for the awaited report, carrying the chat to read', async () => {
    await rig.report()
    await rig.report()
    await rig.report(completion({ turnId: 'turn-second-report' }))

    expect(rig.woken).toEqual([])
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

    expect(rig.woken).toHaveLength(1)
    const batch = rig.woken[0]!
    expect(batch.items).toHaveLength(1)
    expect(batch.items[0]).toMatchObject({
      kind: 'finished',
      state: 'held',
      holdKey: HOLD_KEY,
      directNotice: null,
      source: { kind: 'agent-session', id: SESSION, worktreeId: WORKSPACE }
    })
    expect(freshenInboxBatch(batch, rig.stores.inbox)?.items).toHaveLength(1)
    expect(pendingAvatarChatReport(SESSION)).toBeNull()
    expect(rig.delivered).toEqual([])
  })

  it('closes the report when its wake reaches the avatar, with no late alert or needs-you count', async () => {
    await rig.report()
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    const sent = rig.avatar.host.sent.at(-1)!
    rig.avatar.host.journal.submissions = [
      rootSubmission('avatar-prompt', {
        clientMessageId: sent.clientMessageId,
        origin: 'host',
        source: undefined
      })
    ]
    rig.avatar.host.journal.items = [
      runningTurn('avatar-follow-up', agentJournalSubmissionKey(sent.clientMessageId), 2)
    ]
    rig.avatar.host.journal.working = true
    rig.avatar.host.working('avatar-1')
    await vi.advanceTimersByTimeAsync(0)

    expect(rig.item()?.state).toBe('resolved')
    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)
    expect(rig.delivered).toEqual([])
    expect(rig.ledger.snapshot()).toEqual([])
    expect(rig.state()).toMatchObject({ needsYou: 0, items: [] })
  })

  it.each(['wake refused', 'lease ended', 'no lease', 'avatar never starts its wake'] as const)(
    'ends quietly when %s',
    async (failure) => {
      if (failure === 'wake refused') {
        rig.failWake()
      }
      if (failure === 'no lease') {
        rig.hold.setPresence(null)
      }
      await rig.report()
      if (failure === 'lease ended') {
        rig.hold.setPresence(null)
      }
      await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS + 1)

      expect(rig.item()?.state).toBe('resolved')
      expect(rig.delivered).toEqual([])
      expect(rig.ledger.snapshot()).toEqual([])
      expect(rig.state()).toMatchObject({ needsYou: 0, items: [] })
    }
  )

  it('cannot pass a report to the person as a needs-you notification', async () => {
    await rig.report()
    const notify = vi.fn(async () => true)
    const pass = new AvatarPass({
      stores: rig.stores,
      hold: rig.hold,
      notify,
      dismiss: () => {}
    })
    await expect(pass.pass({ itemIds: [rig.item()!.id] })).rejects.toMatchObject({
      code: 'avatar_verb_refused'
    })
    expect(notify).not.toHaveBeenCalled()
  })

  it('does not wake for an untouched chat in the same active workspace', async () => {
    await rig.report(completion({ sessionId: 'another-chat' }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

    expect(rig.ledger.snapshot()).toEqual([])
    expect(rig.woken).toEqual([])
    expect(pendingAvatarChatReport(SESSION)).not.toBeNull()
  })

  it.each(['steered', 'queued'] as const)(
    'keeps the awaited report after a person adds a %s wish',
    async (delivery) => {
      const avatarMessageId = rig.worker.sent[0]!.clientMessageId
      rig.worker.journal.items = [
        runningTurn('turn-report', agentJournalSubmissionKey(avatarMessageId), 2)
      ]
      await vi.advanceTimersByTimeAsync(1)
      const person = rootSubmission('refund-prompt', {
        submittedAt: NOW + 1,
        ...(delivery === 'queued'
          ? { origin: 'host', source: undefined, queuedMessageId: 'refund-follow-up' }
          : {})
      })
      rig.worker.journal.submissions.push(person)
      rig.worker.journal.items.push(
        userRow(
          agentJournalSubmissionKey(person.clientMessageId),
          3,
          'Also show the refund on the Undo button, like "Undo (+120)".'
        )
      )
      const wait = pendingAvatarChatReport(SESSION)

      await rig.report(completion({ turnId: 'previous-turn', completedAt: NOW + 2 }))
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      expect(pendingAvatarChatReport(SESSION)).toBe(wait)
      expect(rig.woken).toEqual([])

      rig.worker.journal.items[0] = reportRow(avatarMessageId)
      await rig.report(completion({ completedAt: Date.now() }))
      await rig.report(completion({ completedAt: Date.now() }))
      rig.worker.journal.items.push({
        ...reportRow(person.clientMessageId, 'person-turn'),
        sequence: 4
      })
      await rig.report(completion({ turnId: 'person-turn', completedAt: Date.now() }))
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

      expect(pendingAvatarChatReport(SESSION)).toBeNull()
      expect(rig.woken).toHaveLength(1)
      expect(rig.woken[0]?.items).toEqual([
        expect.objectContaining({
          kind: 'finished',
          holdKey: HOLD_KEY,
          source: { kind: 'agent-session', id: SESSION, worktreeId: WORKSPACE }
        })
      ])
      expect(rig.delivered).toEqual([])
    }
  )

  it('follows an avatar message queued behind a turn, using its handoff identity', async () => {
    vi.spyOn(rig.worker.host, 'send').mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 7,
      cursor: { epoch: 'worker', sequence: 1 },
      value: {
        clientMessageId: 'queued-avatar',
        queued: { messageId: 'queued-card', position: 0, state: 'waiting' }
      }
    })
    await rig.message()
    rig.worker.journal.submissions = [
      rootSubmission('queued-prompt', {
        clientMessageId: 'queue-handoff',
        queuedMessageId: 'queued-card',
        origin: 'host',
        source: { kind: 'agent' },
        submittedAt: NOW + 1
      })
    ]
    rig.worker.journal.items = [reportRow('queue-handoff')]
    await rig.report(completion({ completedAt: NOW + 2 }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toHaveLength(1)
    expect(pendingAvatarChatReport(SESSION)).toBeNull()
  })

  it.each([BILLING_WORKTREE, FOLDER_WORKTREE])(
    'follows the chat launched in %s, without treating its launch prompt as a takeover',
    async (worktreeId) => {
      const harness = createGateHarness(
        userTurn('start an agent', { screenWorktreeId: worktreeId })
      )
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', () => ({
        outcome: { kind: 'structured', sessionId: SESSION, handle: 'chat-handle' },
        worktreeId,
        receipt: {
          mode: 'structured',
          preferred: 'structured',
          reason: 'user_default',
          detail: 'Chat'
        },
        prompt: { outcome: 'journaled', messageId: 'launch-send', delivery: 'submit' }
      }))
      await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: { worktree: worktreeId, agent: 'claude', prompt: 'Fix the conflict.' }
      })
      expect(pendingAvatarChatReport(SESSION)?.messageId).toBe('launch-send')
      rig.worker.journal.submissions = [
        rootSubmission('launch-prompt', {
          clientMessageId: 'launch-send',
          submittedAt: NOW,
          origin: 'host',
          source: { kind: 'user' }
        })
      ]
      rig.worker.journal.items = [reportRow('launch-send')]
      await rig.report(
        completion({
          scope: {
            ...completion().completion.scope,
            workspaceId: worktreeId,
            workspaceKind: worktreeId === FOLDER_WORKTREE ? 'folder' : 'git-worktree'
          }
        })
      )
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      expect(rig.woken).toHaveLength(1)
      expect(rig.woken[0]?.items[0]?.source.worktreeId).toBe(worktreeId)
      harness.stores.database.close()
    }
  )

  it('ignores an earlier in-flight turn, then follows the avatar message', async () => {
    await rig.report(completion({ turnId: 'previous-turn' }))
    expect(pendingAvatarChatReport(SESSION)).not.toBeNull()
    await rig.report()
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toHaveLength(1)
  })

  it('does not keep a wait for a message the chat refused', async () => {
    vi.spyOn(rig.worker.host, 'send').mockResolvedValueOnce({
      ok: false,
      refusal: { code: 'agent_session_conflict', message: 'Chat changed' }
    })
    await expect(rig.message()).rejects.toMatchObject({ code: 'avatar_verb_refused' })
    await rig.report()
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(pendingAvatarChatReport(SESSION)).toBeNull()
    expect(rig.woken).toEqual([])
  })

  it('drops a pending follow-up if its report was already resolved', async () => {
    await rig.report()
    rig.ledger.resolve(HOLD_KEY)
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toEqual([])
  })

  it('does not reopen a resolved report after a duplicate send and completion', async () => {
    const messageId = rig.worker.sent[0]!.clientMessageId
    await rig.report()
    rig.ledger.resolve(HOLD_KEY)
    await rig.message(messageId)
    await rig.report()
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

    expect(rig.woken).toEqual([])
    expect(rig.stores.inbox.listByState(['resolved'])).toHaveLength(1)
    expect(rig.state()).toMatchObject({ needsYou: 0, items: [] })
  })

  it.each(['cancellation', 'superseded'] as const)(
    'ignores a %s instead of claiming a report is ready',
    async (outcome) => {
      await rig.report(completion({ outcome }))
      await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
      expect(rig.ledger.snapshot()).toEqual([])
      expect(rig.woken).toEqual([])
    }
  )

  it('ignores prompt attention, an end, and a successful turn still waiting on the user', async () => {
    await offerAvatarTurnCompletion({ type: 'end' })
    await offerAvatarTurnCompletion({
      type: 'prompt',
      prompt: {
        sessionId: SESSION,
        scope: completion().completion.scope,
        promptId: 'approval-1',
        raisedAt: NOW
      }
    })
    await rig.report(completion({ awaitingUser: true }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.ledger.snapshot()).toEqual([])
    expect(rig.woken).toEqual([])
  })

  it('ignores a completion from before the message, and never wakes itself', async () => {
    await rig.report(completion({ completedAt: NOW - 1 }))
    await rig.report(completion({ sessionId: 'avatar-1' }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.ledger.snapshot()).toEqual([])
    expect(rig.woken).toEqual([])
  })

  it('keeps failures as recaps without suppressing the existing failure notification', async () => {
    await rig.report(completion({ outcome: 'failure' }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.ledger.snapshot()).toEqual([
      expect.objectContaining({
        kind: 'failed',
        informational: true,
        state: 'direct',
        directNotice: null
      })
    ])
    expect(rig.woken).toEqual([])
  })
})
