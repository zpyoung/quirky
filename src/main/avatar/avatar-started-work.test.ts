import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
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
import { terminalReportCommandParams } from './avatar-terminal-report-rows.test-fixture'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { buildRegistry, isStreamingMethod } from '../runtime/rpc/core'
import { AGENT_MENTION_METHODS } from '../runtime/rpc/methods/agent-mention'
import * as mentionRuntime from '../runtime/agent-mentions/agent-mention-runtime'
import { AgentMentionService } from '../runtime/agent-mentions/agent-mention-service'
import {
  chatRecord,
  mentionTestDirectory,
  mentionTestStore
} from '../runtime/agent-mentions/agent-mention-test-store.test-fixture'
import {
  NOW,
  WORKSPACE,
  SESSION,
  HOLD_KEY,
  completion,
  reportRow,
  rig
} from './avatar-started-work.test-fixture'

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

  it('tells the avatar once when a launched chat pings its finish report and then ends its turn', async () => {
    // the session and report text are Pi-Bolt's own, from the chat that was reported twice
    const piBolt = 'pi-bolt-p6bbc767439_125c2a42_78de_44da_8023_c67662aafc30'
    const result =
      'Built and linked WRK6-9 to https://github.com/zpyoung/workday-shopscout/pull/46. All 262 frontend tests and the production build passed locally; GitHub checks have not reported yet.'
    const avatarId = rig.avatar.runtime.currentSessionId()
    if (!isQuirkySessionId(piBolt) || avatarId === null) {
      throw new Error('the avatar and the reporting chat must have Quirky session IDs')
    }
    const harness = createGateHarness(
      userTurn('start an agent', { screenWorktreeId: FOLDER_WORKTREE })
    )
    let launchText = ''
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', (params) => {
      launchText = z.object({ prompt: z.object({ text: z.string() }) }).parse(params).prompt.text
      return {
        outcome: { kind: 'structured', sessionId: piBolt, handle: 'chat-handle' },
        worktreeId: FOLDER_WORKTREE,
        receipt: {
          mode: 'structured',
          preferred: 'structured',
          reason: 'user_default',
          detail: 'Chat'
        },
        prompt: { outcome: 'journaled', messageId: 'launch-send', delivery: 'submit' }
      }
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.launch',
      args: { worktree: FOLDER_WORKTREE, agent: 'claude', prompt: 'Build WRK6-9 from the plan.' }
    })
    expect(pendingAvatarChatReport(piBolt)?.messageId).toBe('launch-send')

    const service = new AgentMentionService({
      directory: mentionTestDirectory(mentionTestStore([chatRecord(piBolt)])),
      host: mentionRuntime.createAgentMentionHostPort()
    })
    // the real directory hides the avatar; the person saw this ping arrive, so only delivery is faked
    const delivered = vi.spyOn(service, 'send').mockResolvedValue({
      pingId: 'ping-pi-bolt',
      hop: 1,
      origin: 'agent',
      to: {
        handle: 'avatar',
        kind: 'structured',
        sessionId: avatarId,
        liveSessionId: avatarId,
        terminalHandle: null,
        agent: null,
        name: null,
        workspaceId: null
      },
      delivery: 'accepted'
    })
    vi.spyOn(mentionRuntime, 'agentMentionServiceFor').mockReturnValue(service)
    const runtime = new QuirkyRuntimeService()
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
    const method = buildRegistry(AGENT_MENTION_METHODS).get('agentMention.send')
    if (method === undefined || method.params === null || isStreamingMethod(method)) {
      throw new Error('the ping RPC must be registered')
    }
    await expect(
      method.handler(method.params.parse(terminalReportCommandParams(launchText, result)), {
        runtime,
        caller: { kind: 'local-cli' },
        orchestrationCaller: {
          sessionId: piBolt,
          quirkySessionId: piBolt,
          address: `quirky_session_id:${piBolt}`,
          terminalHandle: null,
          paneKey: null,
          workspaceId: FOLDER_WORKTREE
        }
      })
    ).resolves.toMatchObject({ delivery: 'accepted' })
    expect(delivered).toHaveBeenCalledOnce()
    expect(pendingAvatarChatReport(piBolt)).toBeNull()

    rig.worker.journal.submissions = [
      rootSubmission('launch-prompt', {
        clientMessageId: 'launch-send',
        submittedAt: NOW,
        origin: 'host',
        source: { kind: 'user' }
      })
    ]
    rig.worker.journal.items = [reportRow('launch-send')]
    await offerAvatarTurnCompletion(
      completion({ sessionId: piBolt, completedAt: NOW + 60_000 }),
      async () => rig.worker.journal
    )
    await vi.advanceTimersByTimeAsync(AVATAR_BATCH_WINDOW_MS)
    expect(rig.woken).toEqual([])
    vi.restoreAllMocks()
    harness.stores.database.close()
  })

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
