import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionFailureFact,
  type UnreadAgentSessionFailureFact
} from '../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session-record'
import { refuseUnclassified } from '../../../shared/agent-session-wire-refusals'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session-turn-completion-wire'
import { DISPATCH_REJECTED_CANCELLED } from '../../../shared/structured-agent-session-dispatch-rejection'
import type { QueuedMessageState } from '../agent-session-journal/queued-message-table'
import { runPeerTurn, type PeerTurnHost } from './peer-turn-runner'
import { peerUsage } from './peer-turn-usage'

const SESSION = 'peer-session'
const MESSAGE_ID = 'brief-1'
const USER_ITEM = agentJournalSubmissionKey(MESSAGE_ID)
const TURN_ITEM = 'turn-item'
const LOCATION: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'w',
  workspaceKind: 'git-worktree'
}

// A host whose journal the test writes; every write is announced like a journal publish.
function fakeHost(options: { refuse?: boolean; busy?: boolean } = {}) {
  let items: AgentJournalRenderItem[] = []
  let submissions: AgentJournalSubmission[] = []
  let sequence = 0
  const journalListeners = new Set<() => void>()
  const completionListeners = new Set<(event: AgentSessionTurnCompletionEvent) => void>()
  const cancelled: string[] = []
  let cardState: QueuedMessageState | null = options.busy ? 'waiting' : null
  const publish = (): void => journalListeners.forEach((listener) => listener())
  const host: PeerTurnHost = {
    sendTurn: async () =>
      options.refuse
        ? {
            kind: 'refused',
            refusal: refuseUnclassified('agent_session_conflict', 'Claude Code is signed out.')
          }
        : options.busy
          ? {
              kind: 'queued',
              clientMessageId: MESSAGE_ID,
              queued: { messageId: MESSAGE_ID, position: 1, state: 'waiting' }
            }
          : { kind: 'sent', clientMessageId: MESSAGE_ID, submission: undefined },
    subscribe: async ({ emit }) => {
      const listener = (): void => emit({ type: 'batch' })
      journalListeners.add(listener)
      return () => journalListeners.delete(listener)
    },
    subscribeTurnCompletions: ({ emit }) => {
      completionListeners.add(emit)
      return () => completionListeners.delete(emit)
    },
    journalSnapshot: async (): Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'>> => ({
      items,
      submissions
    }),
    cancelTurn: async (_sessionId, turnId) => {
      cancelled.push(turnId)
    },
    queuedCardState: async () => cardState,
    withdrawQueuedCard: async () => {
      if (cardState === 'waiting' || cardState === 'returned') {
        cardState = 'withdrawn'
        publish()
      }
    },
    fence: () => 1
  }
  const write = (
    itemId: string,
    body: AgentJournalItemBody,
    turnItemId: string | null = TURN_ITEM
  ): void => {
    sequence += 1
    const existing = items.findIndex((item) => item.itemId === itemId)
    const item: AgentJournalRenderItem = {
      itemId,
      revision: sequence,
      body,
      sequence: existing !== -1 ? (items[existing]?.sequence ?? sequence) : sequence,
      observedAt: sequence,
      turnScope: turnItemId === null ? { kind: 'thread' } : { kind: 'turn', turnItemId }
    }
    items = existing !== -1 ? items.with(existing, item) : [...items, item]
    publish()
  }
  const turn = (fields: Partial<AgentJournalTurnLifecycle>): void =>
    write(
      TURN_ITEM,
      {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'running',
        userItemId: USER_ITEM,
        ...fields
      },
      null
    )
  return {
    host,
    cancelled,
    write,
    turn,
    reply: (text: string): void =>
      write('reply', {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text }]
      }),
    reject: (reason: string, rejection?: UnreadAgentSessionFailureFact): void => {
      submissions = [
        {
          clientMessageId: MESSAGE_ID,
          fence: 1,
          payloadFingerprint: '',
          dispatchState: 'rejected',
          providerItemId: null,
          reason,
          ...(rejection === undefined ? {} : { rejection }),
          submittedAt: 0,
          resolvedAt: 0
        }
      ]
      publish()
    },
    /** The queue's hand-off of the card: a submission under its own id, linked to the card. */
    handOff: (
      clientMessageId: string,
      state: QueuedMessageState,
      reason: string | null = null
    ): void => {
      cardState = state
      submissions = [
        ...submissions.filter((submission) => submission.clientMessageId !== clientMessageId),
        {
          clientMessageId,
          queuedMessageId: MESSAGE_ID,
          fence: 1,
          payloadFingerprint: '',
          dispatchState: state === 'dispatched' ? 'pending' : 'rejected',
          providerItemId: null,
          reason,
          submittedAt: 0,
          resolvedAt: state === 'dispatched' ? null : 0
        }
      ]
      publish()
    },
    accept: (clientMessageId: string): void => {
      submissions = submissions.map((submission) =>
        submission.clientMessageId === clientMessageId
          ? { ...submission, dispatchState: 'accepted', resolvedAt: 0 }
          : submission
      )
      publish()
    },
    deleteCard: (): void => {
      cardState = 'withdrawn'
      publish()
    },
    complete: (outcome: AgentSessionTurnCompletionEvent & { type: 'completion' }): void =>
      completionListeners.forEach((listener) => listener(outcome))
  }
}

function run(host: PeerTurnHost, extra: Partial<Parameters<typeof runPeerTurn>[0]> = {}) {
  return runPeerTurn({
    host,
    sessionId: SESSION,
    callerKey: 'consult:lead',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'brief' }]
    },
    operationId: 'op-1',
    timeoutMs: 60_000,
    ...extra
  })
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('runPeerTurn', () => {
  it('returns the final assistant reply and maps estimated usage', async () => {
    const rig = fakeHost()
    const result = run(rig.host)
    await settle()
    rig.turn({})
    rig.reply('not safe, renewLease releases the lock before its await')
    rig.turn({
      state: 'completed',
      outcome: 'success',
      contextUsage: {
        used: {
          kind: 'estimate',
          usage: {
            inputTokens: 100,
            cacheCreationInputTokens: 20,
            cacheReadInputTokens: 30,
            outputTokens: 40
          },
          capturedAt: 0
        }
      }
    })
    await expect(result).resolves.toEqual({
      state: 'replied',
      reply: 'not safe, renewLease releases the lock before its await',
      usage: { inputTokens: 150, outputTokens: 40, costUsd: null }
    })
  })

  it('settles a turn Claude opened before echoing the brief, anchored to no submission', async () => {
    const rig = fakeHost()
    const result = run(rig.host)
    await settle()
    rig.write(
      USER_ITEM,
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'brief' }] },
      null
    )
    rig.turn({ userItemId: TURN_ITEM })
    rig.reply('four calls, not three')
    rig.turn({ userItemId: TURN_ITEM, state: 'completed', outcome: 'success' })
    await expect(result).resolves.toMatchObject({
      state: 'replied',
      reply: 'four calls, not three'
    })
  })

  it('resolves on the completion edge even when the lifecycle row is not yet revised', async () => {
    const rig = fakeHost()
    const result = run(rig.host)
    await settle()
    rig.turn({})
    rig.reply('done')
    rig.complete({
      type: 'completion',
      completion: {
        scope: LOCATION,
        sessionId: SESSION,
        turnId: 'turn-1',
        outcome: 'success',
        completedAt: 1
      }
    })
    await expect(result).resolves.toMatchObject({
      state: 'replied',
      reply: 'done'
    })
  })

  it('maps a usage-limit status row to rate-limited with its reset time', async () => {
    const rig = fakeHost()
    const result = run(rig.host)
    await settle()
    rig.turn({})
    rig.write('limit', {
      kind: 'status',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', {
          usageLimit: { resetsAt: 1_800_000_000_000 }
        }),
        { surface: 'row' }
      )
    })
    rig.turn({ state: 'completed', outcome: 'failure' })
    await expect(result).resolves.toMatchObject({
      state: 'failed',
      failure: { reason: 'rate-limited', resetsAt: 1_800_000_000_000 }
    })
  })

  it('reads a failure near the context window as context-limit', async () => {
    const rig = fakeHost()
    const result = run(rig.host)
    await settle()
    rig.turn({
      state: 'completed',
      outcome: 'failure',
      contextUsage: {
        window: { tokens: 1000, capturedAt: 0 },
        used: {
          kind: 'report',
          model: 'm',
          usedTokens: 960,
          windowTokens: 1000,
          percentage: 96,
          categories: [],
          capturedAt: 0
        }
      }
    })
    await expect(result).resolves.toMatchObject({
      state: 'failed',
      failure: { reason: 'context-limit' },
      usage: { inputTokens: 960, outputTokens: 0 }
    })
  })

  it('reads any other failure, and a child lost without a verdict, as crashed', async () => {
    const failing = fakeHost()
    const failure = run(failing.host)
    await settle()
    failing.turn({ state: 'completed', outcome: 'failure' })
    await expect(failure).resolves.toMatchObject({
      failure: { reason: 'crashed' }
    })

    const lost = fakeHost()
    const exited = run(lost.host)
    await settle()
    lost.reply('half an answer')
    lost.turn({ state: 'interrupted' })
    await expect(exited).resolves.toMatchObject({
      failure: { reason: 'crashed' }
    })
  })

  it('treats an unknown outcome with a final reply as replied, and without one as crashed', async () => {
    const answered = fakeHost()
    const withReply = run(answered.host)
    await settle()
    answered.reply('an answer')
    answered.turn({ state: 'completed' })
    await expect(withReply).resolves.toMatchObject({
      state: 'replied',
      reply: 'an answer'
    })

    const silent = fakeHost()
    const withoutReply = run(silent.host)
    await settle()
    silent.turn({ state: 'completed' })
    await expect(withoutReply).resolves.toMatchObject({
      failure: { reason: 'crashed' }
    })
  })

  it('cancels a turn past the timeout and records it as timed-out', async () => {
    vi.useFakeTimers()
    const rig = fakeHost()
    const result = run(rig.host, { timeoutMs: 1_000 })
    await vi.advanceTimersByTimeAsync(0)
    rig.turn({})
    await vi.advanceTimersByTimeAsync(1_000)
    expect(rig.cancelled).toEqual(['turn-1'])
    rig.turn({ state: 'completed', outcome: 'cancellation' })
    await expect(result).resolves.toMatchObject({
      failure: { reason: 'timed-out' }
    })
  })

  it('keeps partial text as incomplete when the consult stops the peer', async () => {
    const rig = fakeHost()
    const stop = new AbortController()
    const result = run(rig.host, { stop: stop.signal })
    await settle()
    rig.turn({})
    rig.reply('so far the lock')
    stop.abort()
    await settle()
    expect(rig.cancelled).toEqual(['turn-1'])
    rig.turn({ state: 'completed', outcome: 'cancellation' })
    await expect(result).resolves.toEqual({
      state: 'incomplete',
      reply: 'so far the lock',
      usage: null,
      failure: { reason: 'stopped', detail: 'Stopped.', resetsAt: null }
    })
  })

  it('cancels the turn of a brief stopped before its turn opened, once it opens', async () => {
    const rig = fakeHost()
    const stop = new AbortController()
    const result = run(rig.host, { stop: stop.signal })
    await settle()
    stop.abort()
    await settle()
    expect(rig.cancelled).toEqual([])
    rig.turn({})
    await settle()
    expect(rig.cancelled).toEqual(['turn-1'])
    rig.turn({ state: 'completed', outcome: 'cancellation' })
    await expect(result).resolves.toMatchObject({
      state: 'failed',
      failure: { reason: 'stopped' }
    })
  })

  it('keeps waiting on a slow cancel once the stopped turn has opened', async () => {
    vi.useFakeTimers()
    const rig = fakeHost()
    const stop = new AbortController()
    const result = run(rig.host, { stop: stop.signal })
    await vi.advanceTimersByTimeAsync(0)
    stop.abort()
    await vi.advanceTimersByTimeAsync(0)
    rig.turn({})
    rig.reply('so far')
    // past the 30s open grace, short of the turn timeout
    await vi.advanceTimersByTimeAsync(40_000)
    rig.turn({ state: 'completed', outcome: 'cancellation' })
    await expect(result).resolves.toMatchObject({ state: 'incomplete', reply: 'so far' })
  })

  it('never sends a brief stopped before it went out', async () => {
    const rig = fakeHost()
    const send = vi.spyOn(rig.host, 'sendTurn')
    const stop = new AbortController()
    stop.abort()
    await expect(run(rig.host, { stop: stop.signal })).resolves.toMatchObject({
      state: 'failed',
      failure: { reason: 'stopped' }
    })
    expect(send).not.toHaveBeenCalled()
  })

  it("costs the turn at its share of the session's running total (SC-15)", async () => {
    const used = {
      kind: 'estimate' as const,
      usage: {
        inputTokens: 10,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 5
      },
      capturedAt: 1
    }
    const rig = fakeHost()
    // an earlier brief's turn, which the session's total already counted
    rig.write(
      'earlier-turn',
      {
        kind: 'turn',
        turnId: 'turn-0',
        state: 'completed',
        contextUsage: { sessionCost: { usd: 0.5, capturedAt: 0 } }
      },
      null
    )
    const result = run(rig.host)
    await settle()
    rig.turn({})
    rig.reply('ok')
    rig.turn({
      state: 'completed',
      outcome: 'success',
      contextUsage: { used, sessionCost: { usd: 0.75, capturedAt: 1 } }
    })
    await expect(result).resolves.toMatchObject({
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.25 }
    })
    // a total below the earlier one is a restarted count
    expect(peerUsage({ used, sessionCost: { usd: 0.25, capturedAt: 1 } }, 0.5)?.costUsd).toBe(0.25)
    expect(peerUsage({ used }, 0.5)?.costUsd).toBeNull()
  })

  it('says that a cost is an estimate, and gives none when the turn before has no known cost', async () => {
    const used = {
      kind: 'estimate' as const,
      usage: {
        inputTokens: 10,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 5
      },
      capturedAt: 1
    }
    const turnCost = async (...earlierTotals: (number | null)[]) => {
      const rig = fakeHost()
      for (const [index, usd] of earlierTotals.entries()) {
        const cost = usd === null ? {} : { contextUsage: { sessionCost: { usd, capturedAt: 0 } } }
        const turnId = `earlier-${index}`
        rig.write(turnId, { kind: 'turn', turnId, state: 'completed', ...cost }, null)
      }
      const result = run(rig.host)
      await settle()
      rig.turn({})
      rig.reply('ok')
      rig.turn({
        state: 'completed',
        outcome: 'success',
        contextUsage: { used, sessionCost: { usd: 0.75, capturedAt: 1, quality: 'estimated' } }
      })
      return (await result).usage
    }
    await expect(turnCost()).resolves.toEqual({
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.75,
      costQuality: 'estimated'
    })
    const unknown = { inputTokens: 10, outputTokens: 5, costUsd: null }
    // as an older version of the app wrote it
    await expect(turnCost(null)).resolves.toEqual(unknown)
    // a turn that ended without a result, which the total may count
    await expect(turnCost(0.25, null)).resolves.toEqual(unknown)
  })

  it('reads a refused or rejected brief as unavailable', async () => {
    const refused = fakeHost({ refuse: true })
    await expect(run(refused.host)).resolves.toMatchObject({
      failure: { reason: 'unavailable', detail: 'Claude Code is signed out.' }
    })

    const rejected = fakeHost()
    const result = run(rejected.host)
    await settle()
    rejected.reject('The agent could not start.')
    await expect(result).resolves.toMatchObject({
      failure: { reason: 'unavailable', detail: 'The agent could not start.' }
    })
  })

  it('reads a harness that died while starting as crashed, and a missing one as unavailable', async () => {
    const started = fakeHost()
    const crashed = run(started.host)
    await settle()
    started.reject(
      'Codex stopped before it finished starting.',
      agentSessionFailureFact('providerStartFailed')
    )
    await expect(crashed).resolves.toMatchObject({
      failure: { reason: 'crashed', detail: 'Codex stopped before it finished starting.' }
    })

    const missing = fakeHost()
    const unavailable = run(missing.host)
    await settle()
    missing.reject('Codex is not installed.', agentSessionFailureFact('cliMissing'))
    await expect(unavailable).resolves.toMatchObject({ failure: { reason: 'unavailable' } })
  })

  it('reports the newest tool call as activity and clears it when the turn ends', async () => {
    const rig = fakeHost()
    const activity: (string | null)[] = []
    const result = run(rig.host, {
      onActivity: (line) => activity.push(line),
      activityIntervalMs: 0
    })
    await settle()
    rig.turn({})
    rig.write('call-1', {
      kind: 'tool-call',
      name: 'Read',
      input: { file_path: 'src/main/pty/reattach.ts' },
      state: 'running'
    })
    await settle()
    rig.reply('done')
    rig.turn({ state: 'completed', outcome: 'success' })
    await result
    expect(activity[0]).toMatch(/^reading .*reattach\.ts$/)
    expect(activity.at(-1)).toBeNull()
  })
  describe('queued delivery, as a debate lead turn uses', () => {
    it('follows a send queued behind the active turn to its reply', async () => {
      const rig = fakeHost({ busy: true })
      const result = run(rig.host, { delivery: 'queue', timeoutMs: undefined })
      await settle()
      rig.handOff('hand-off-1', 'dispatched')
      const userItemId = agentJournalSubmissionKey('hand-off-1')
      rig.turn({ userItemId })
      rig.reply('my position')
      rig.turn({ userItemId, state: 'completed', outcome: 'success' })

      await expect(result).resolves.toMatchObject({ state: 'replied', reply: 'my position' })
    })

    it('follows the card to its next send when a Stop took the first one back', async () => {
      const rig = fakeHost({ busy: true })
      const result = run(rig.host, { delivery: 'queue', timeoutMs: undefined })
      await settle()
      rig.handOff('hand-off-1', 'dispatched')
      await settle()
      rig.handOff('hand-off-1', 'waiting', DISPATCH_REJECTED_CANCELLED)
      await settle()
      rig.handOff('hand-off-2', 'dispatched')
      const userItemId = agentJournalSubmissionKey('hand-off-2')
      rig.turn({ userItemId })
      rig.reply('sent again')
      rig.turn({ userItemId, state: 'completed', outcome: 'success' })

      await expect(result).resolves.toMatchObject({ state: 'replied', reply: 'sent again' })
    })

    it('ends with the refusal when the lead refuses the card', async () => {
      const rig = fakeHost({ busy: true })
      const result = run(rig.host, { delivery: 'queue', timeoutMs: undefined })
      await settle()
      rig.handOff('hand-off-1', 'returned', 'Claude Code is signed out.')

      await expect(result).resolves.toMatchObject({
        state: 'failed',
        failure: { detail: 'Claude Code is signed out.' }
      })
    })

    it('ends when the owner deletes the queued card', async () => {
      const rig = fakeHost({ busy: true })
      const result = run(rig.host, { delivery: 'queue', timeoutMs: undefined })
      await settle()
      rig.deleteCard()

      await expect(result).resolves.toMatchObject({
        state: 'failed',
        failure: { reason: 'stopped' }
      })
    })

    it('takes an unsent card off the queue when stopped', async () => {
      const rig = fakeHost({ busy: true })
      const stop = new AbortController()
      const result = run(rig.host, {
        delivery: 'queue',
        timeoutMs: undefined,
        stop: stop.signal
      })
      await settle()
      stop.abort()

      await expect(result).resolves.toMatchObject({
        state: 'failed',
        failure: { reason: 'stopped' }
      })
      await expect(rig.host.queuedCardState(SESSION, MESSAGE_ID)).resolves.toBe('withdrawn')
    })

    describe('steered into the turn already running', () => {
      const HAND_OFF = 'hand-off-1'
      const OWNER_TURN = { userItemId: agentJournalSubmissionKey('owner-message') }

      // The owner's turn is running and has written text when the card is steered into it.
      async function steered(extra: Partial<Parameters<typeof runPeerTurn>[0]> = {}) {
        const rig = fakeHost({ busy: true })
        rig.turn(OWNER_TURN)
        rig.reply('about the owner question')
        const result = run(rig.host, { delivery: 'queue', timeoutMs: undefined, ...extra })
        await settle()
        rig.handOff(HAND_OFF, 'dispatched')
        rig.write(agentJournalSubmissionKey(HAND_OFF), {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'brief' }]
        })
        await settle()
        return { rig, result }
      }

      it('reads the reply that turn wrote after the card landed', async () => {
        vi.useFakeTimers()
        const { rig, result } = await steered()
        rig.accept(HAND_OFF)
        rig.write('answer', {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'my position' }]
        })
        rig.turn({ ...OWNER_TURN, state: 'completed', outcome: 'success' })
        await vi.advanceTimersByTimeAsync(1_000)

        await expect(result).resolves.toMatchObject({ state: 'replied', reply: 'my position' })
      })

      it('fails when that turn wrote nothing after the card landed', async () => {
        vi.useFakeTimers()
        const { rig, result } = await steered()
        rig.accept(HAND_OFF)
        rig.turn({ ...OWNER_TURN, state: 'completed', outcome: 'success' })
        await vi.advanceTimersByTimeAsync(1_000)

        await expect(result).resolves.toMatchObject({
          state: 'failed',
          failure: {
            reason: 'crashed',
            detail: 'The peer ended its turn without answering the brief.'
          }
        })
      })

      it('follows the turn the card opened itself when the steer was refused', async () => {
        vi.useFakeTimers()
        const { rig, result } = await steered()
        rig.turn({ ...OWNER_TURN, state: 'completed', outcome: 'success' })
        rig.accept(HAND_OFF)
        await vi.advanceTimersByTimeAsync(500)
        const ownTurn = (fields: Partial<AgentJournalTurnLifecycle>): void =>
          rig.write(
            'own-turn',
            {
              kind: 'turn',
              turnId: 'turn-2',
              state: 'running',
              userItemId: agentJournalSubmissionKey(HAND_OFF),
              ...fields
            },
            null
          )
        ownTurn({})
        await vi.advanceTimersByTimeAsync(5_000)
        rig.write(
          'own-answer',
          {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'from its own turn' }]
          },
          'own-turn'
        )
        ownTurn({ state: 'completed', outcome: 'success' })

        await expect(result).resolves.toMatchObject({
          state: 'replied',
          reply: 'from its own turn'
        })
      })

      it('cancels that turn when stopped, and takes back the card the cancel returned', async () => {
        const stop = new AbortController()
        const { rig, result } = await steered({ stop: stop.signal })
        stop.abort()
        await settle()
        await settle()
        expect(rig.cancelled).toEqual(['turn-1'])
        rig.handOff(HAND_OFF, 'waiting', DISPATCH_REJECTED_CANCELLED)

        await expect(result).resolves.toMatchObject({
          state: 'failed',
          failure: { reason: 'stopped' }
        })
        await expect(rig.host.queuedCardState(SESSION, MESSAGE_ID)).resolves.toBe('withdrawn')
      })
    })

    it('still refuses a busy session for a brief sent now', async () => {
      const rig = fakeHost({ busy: true })

      await expect(run(rig.host)).resolves.toMatchObject({
        state: 'failed',
        failure: { reason: 'crashed' }
      })
    })

    it('never times out a turn sent with no timeout', async () => {
      vi.useFakeTimers()
      const rig = fakeHost()
      const result = run(rig.host, { timeoutMs: undefined, delivery: 'queue' })
      await settle()
      rig.turn({})
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(rig.cancelled).toEqual([])
      rig.reply('late but whole')
      rig.turn({ state: 'completed', outcome: 'success' })

      await expect(result).resolves.toMatchObject({ state: 'replied', reply: 'late but whole' })
    })
  })
})
