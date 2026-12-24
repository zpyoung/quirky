import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import { agentSessionFailureFact, providerDiagnostic } from '../../shared/agent-session-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../../shared/agent-session-journal-types'
import {
  AVATAR_BATCH_WINDOW_MS,
  AVATAR_DELIVERY_DEADLINE_MS
} from '../../shared/avatar/avatar-types'
import { pendingAvatarChatReport } from './avatar-chat-follow-up'
import { freshenInboxBatch } from './avatar-inbox'
import { AvatarPass } from './avatar-pass'
import { rootSubmission, runningTurn, userRow } from './avatar-runtime.test-fixture'
import {
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  createGateHarness,
  SESSION_ID,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { offerAvatarTurnCompletion } from './avatar-started-work'
import {
  NOW,
  WORKSPACE,
  SESSION,
  HOLD_KEY,
  completion,
  reportRow,
  rig
} from './avatar-started-work.test-fixture'

function assistantRow(
  itemId: string,
  sequence: number,
  turnItemId: string,
  text: string
): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a report is read for its turn scope, role and text blocks only.
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    turnScope: { kind: 'turn', turnItemId },
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  } as AgentJournalRenderItem
}

function failedTurnRow(itemId: string, sequence: number, turnId: string): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: turn reading uses only the item's sequence, root-ness and turn body.
  return {
    itemId,
    revision: 3,
    sequence,
    observedAt: 1,
    turnScope: { kind: 'thread' },
    body: { kind: 'turn', turnId, state: 'completed', outcome: 'failure' }
  } as AgentJournalRenderItem
}

function statusRow(
  itemId: string,
  sequence: number,
  turnItemId: string,
  body: AgentJournalStatusItem
): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failure is read for its turn scope and status body only.
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    turnScope: { kind: 'turn', turnItemId },
    body
  } as AgentJournalRenderItem
}

describe('avatar follow-up when an agent reports', () => {
  it('wakes at once without a user message, once for the awaited report, carrying the chat to read', async () => {
    await rig.report()
    await rig.report()
    await rig.report(completion({ turnId: 'turn-second-report' }))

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

  it("titles a chat report from its reply and shows that turn's reply alone", async () => {
    const messageId = rig.worker.sent.at(-1)!.clientMessageId
    const reply =
      'Plan ready for WRK6-9 in price-since-last-ask: show the price change since the last ask.\nPi-Bolt can build it next.'
    rig.worker.journal.items = [
      assistantRow('earlier-reply', 1, 'turn:turn-earlier', 'Looked at the ShopScout repo.'),
      reportRow(messageId),
      assistantRow('report-reply', 3, 'turn:turn-report', reply),
      assistantRow('later-reply', 4, 'turn:turn-later', 'Started on the next ask.')
    ]
    await rig.report()

    expect(rig.item()).toMatchObject({
      title:
        'Plan ready for WRK6-9 in price-since-last-ask: show the price change since the last ask.',
      context: reply,
      originalText: `Chat ${SESSION} finished a turn. Read its report and follow up on any work waiting for it.`
    })
  })

  it('keeps a plain title for a chat report with no reply text', async () => {
    await rig.report()

    expect(rig.item()?.title).toBe('An agent has a report ready')
    expect(rig.item()?.context).toBeUndefined()
  })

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

  it('keeps a report resolved right after its wake resolved, never passing it to you', async () => {
    await rig.report()
    rig.ledger.resolve(HOLD_KEY)
    await vi.advanceTimersByTimeAsync(AVATAR_DELIVERY_DEADLINE_MS)
    expect(rig.woken).toHaveLength(1)
    expect(rig.item()?.state).toBe('resolved')
    expect(rig.delivered).toEqual([])
  })

  it('does not reopen a resolved report after a duplicate send and completion', async () => {
    const messageId = rig.worker.sent[0]!.clientMessageId
    await rig.report()
    rig.ledger.resolve(HOLD_KEY)
    await rig.message(messageId)
    await rig.report()
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

    expect(rig.woken).toHaveLength(1)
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

  it('says what failed on the ShopScout review chat, from its own Codex error row', async () => {
    const turnId = '01a2a560-e62b-7eb1-9555-eab30d37eb3e'
    const lifecycleId = `legacy:codex:${SESSION}:turn-lifecycle%3A${turnId}`
    const text = "The 'gpt-6' model is not supported when using Codex with a ChatGPT account."
    rig.worker.journal.items = [
      failedTurnRow(lifecycleId, 10, turnId),
      statusRow('quirky:provider-frame%3Acodex%3Ab253c05f%3A2', 8, lifecycleId, {
        kind: 'status',
        text,
        tone: 'error',
        providerFrame: {
          provider: 'codex',
          kind: 'notification:error',
          payload: { head: '{}', byteLength: 2, digest: 'fbd8b208', truncated: false }
        }
      })
    ]
    await rig.report(completion({ outcome: 'failure', turnId }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

    expect(rig.ledger.snapshot()).toEqual([
      expect.objectContaining({ kind: 'failed', title: 'A turn failed', context: text })
    ])
  })

  it('names a usage limit, which the chat stores as a warning, as the reason', async () => {
    const words = agentSessionFailureWords(
      agentSessionFailureFact('usageLimitReached', {
        detail: providerDiagnostic("You've hit your limit · resets 7pm", 'person')
      }),
      { agentName: 'Claude', provider: 'claude', surface: 'row' }
    )
    rig.worker.journal.items = [
      failedTurnRow('turn:turn-report', 2, 'turn-report'),
      statusRow('codex-warning', 3, 'turn:turn-report', {
        kind: 'status',
        tone: 'warning',
        text: 'Under-development features enabled: memories.'
      }),
      statusRow('usage-limit', 4, 'turn:turn-report', {
        kind: 'status',
        tone: 'warning',
        ...words
      }),
      statusRow('later-warning', 5, 'turn:turn-report', {
        kind: 'status',
        tone: 'warning',
        text: 'Reconnecting... 1/5'
      })
    ]
    await rig.report(completion({ outcome: 'failure' }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

    expect(rig.ledger.snapshot()).toEqual([
      expect.objectContaining({ kind: 'failed', context: words.text })
    ])
  })

  it('says the chat gave no reason, rather than nothing, when no error row was recorded', async () => {
    rig.worker.journal.items = []
    await rig.report(completion({ outcome: 'failure' }))
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)

    expect(rig.ledger.snapshot()).toEqual([
      expect.objectContaining({
        kind: 'failed',
        context: "The chat didn't record why. Open it to see whether the agent carried on."
      })
    ])
  })
})
