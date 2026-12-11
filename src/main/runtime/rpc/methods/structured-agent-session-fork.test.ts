import { describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session-record'
import type { AgentSessionDormantSegment } from '../../../../shared/agent-session-segment'
import { buildPendingHarnessHandoff } from '../../../native-chat/harness-switch/harness-switch-handoff-delivery'
import { segmentOfItem } from '../../../native-chat/harness-switch/segment-attribution'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/structured-agent-session-adapter'
import { claudeAndCodexRouter } from '../../../native-chat/agent-session-wire/structured-agent-session-adapter-router-test-support'
import { claudeProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import {
  forkStructuredAgentSession,
  structuredChatCopiesConversation,
  type StructuredAgentSessionForkCreateInput,
  type StructuredAgentSessionForkPorts
} from './structured-agent-session-fork'
import type { AgentSessionFoundingSeed } from '../../agent-session-reservation-admission'

const SOURCE: AgentSessionRecord = {
  schemaVersion: 2,
  sessionId: 'omp_source',
  provider: 'omp',
  conversationName: 'Parser work',
  location: {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'repo_1::/tmp/wt-a',
    workspaceKind: 'folder'
  },
  providerHandleChain: [],
  accountHome: { variable: 'OMP_HOME', path: '/home/work/.omp' },
  lease: {
    sessionId: 'omp_source',
    runtimeKind: 'native',
    runtimeFence: 1,
    handoffStage: null,
    provenHandleLinkId: null,
    ownerProcess: null,
    reservedSpawnToken: null,
    leaseDeadlineAt: 0,
    lastRenewedAt: 0,
    handoffOperationId: null,
    claimKeyId: 'key-1',
    claimStatus: 'live',
    unreconciled: false,
    deathEvidence: null
  },
  createdAt: 1,
  updatedAt: 1
}

type CreatedFork = StructuredAgentSessionForkCreateInput & Partial<AgentSessionFoundingSeed>

function ports(overrides: Partial<StructuredAgentSessionForkPorts> = {}) {
  const created: CreatedFork[] = []
  const value: StructuredAgentSessionForkPorts = {
    record: () => SOURCE,
    isWorking: async () => false,
    canCopy: () => true,
    copy: async () => ({ providerSessionId: 'copy-1' }),
    discardCopy: vi.fn(async () => true),
    history: async () => [],
    create: async (input) => {
      created.push({ ...input, ...input.seed })
    },
    exists: () => false,
    newSessionId: () => 'omp_fork',
    warn: vi.fn(),
    ...overrides
  }
  return { value, created }
}

describe('agentSession.fork', () => {
  it('refuses while a turn is running, before copying anything', async () => {
    const copy = vi.fn(async () => ({ providerSessionId: 'copy-1' }))
    const { value } = ports({ isWorking: async () => true, copy })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({
      ok: false,
      reason: 'busy'
    })
    expect(copy).not.toHaveBeenCalled()
  })

  it('creates the chat from the copy with a divider naming its source', async () => {
    const { value, created } = ports()
    const result = await forkStructuredAgentSession(value, {
      sessionId: SOURCE.sessionId,
      fromItemId: 'item-9',
      title: 'Fork'
    })
    expect(result).toEqual({ ok: true, sessionId: 'omp_fork' })
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ sessionId: 'omp_fork', providerSessionId: 'copy-1' })
    expect(created[0]?.adoptedHistorySuffix?.body).toEqual({
      kind: 'fork',
      fromSessionId: SOURCE.sessionId,
      fromItemId: 'item-9',
      fromTitle: 'Parser work'
    })
    expect(created[0]?.seed?.conversationName).toBe('Fork')
  })

  it('names a fork after its source without enabling full access on the new chat', async () => {
    const { value, created } = ports({
      record: () => ({ ...SOURCE, permissionMode: 'full-access' })
    })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({
      ok: true,
      sessionId: 'omp_fork'
    })
    expect(created[0]?.record.permissionMode).toBe('ask')
    expect(created[0]?.seed?.conversationName).toBe('Parser work (fork)')
  })

  it('founds a Codex fork with the confirmed stricter mode, not the source mode', async () => {
    const { value, created } = ports({
      record: () => ({ ...SOURCE, provider: 'codex', permissionMode: 'auto' }),
      copy: async () => ({ providerSessionId: 'copy-1', codexForkPermissionMode: 'ask' })
    })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({ ok: true, sessionId: 'omp_fork' })
    expect(created[0]).toMatchObject({
      providerSessionId: 'copy-1',
      record: { provider: 'codex', permissionMode: 'ask' }
    })
  })

  it('pins a seeded Codex fork to Ask instead of taking a permissive host default', async () => {
    const { value, created } = ports({
      record: () => ({ ...SOURCE, provider: 'codex' }),
      canCopy: () => false
    })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({ ok: true, sessionId: 'omp_fork' })
    expect(created[0]?.segment).toMatchObject({ agent: 'codex', permissionMode: 'ask' })
  })

  it('answers failed, with no record, when the copy or the create throws', async () => {
    const { value } = ports({
      copy: async () => {
        throw new Error('boom')
      }
    })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({
      ok: false,
      reason: 'failed'
    })
  })

  it('logs why the fork failed', async () => {
    const refusal = new Error('agent_session_operation_invalid')
    const { value } = ports({
      create: async () => {
        throw refusal
      }
    })
    await forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    expect(value.warn).toHaveBeenCalledWith(
      'forking a chat failed',
      expect.objectContaining({ sessionId: SOURCE.sessionId, error: refusal })
    )
  })

  it('deletes the copy when the create fails after copying', async () => {
    const copy = { providerSessionId: 'copy-1', filePath: '/home/.claude/projects/p/copy-1.jsonl' }
    const { value } = ports({
      copy: async () => copy,
      create: async () => {
        throw new Error('refused')
      }
    })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({ ok: false, reason: 'failed' })
    expect(value.discardCopy).toHaveBeenCalledWith(SOURCE, copy, 'omp_fork')
  })

  it('still answers failed, and logs, when deleting the copy throws', async () => {
    const cleanup = new Error('delete failed')
    const { value } = ports({
      create: async () => {
        throw new Error('refused')
      },
      discardCopy: async () => {
        throw cleanup
      }
    })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({ ok: false, reason: 'failed' })
    expect(value.warn).toHaveBeenCalledWith(
      "deleting a failed fork's conversation copy failed",
      expect.objectContaining({ copySessionId: 'copy-1', error: cleanup })
    )
  })

  it('keeps the copy a durable chat adopted, and deletes nothing when the copy itself failed', async () => {
    const adopted = ports({
      create: async () => {
        throw new Error('tab unconfirmed')
      },
      exists: () => true
    })
    await forkStructuredAgentSession(adopted.value, { sessionId: SOURCE.sessionId })
    expect(adopted.value.discardCopy).not.toHaveBeenCalled()

    const uncopied = ports({
      copy: async () => {
        throw new Error('boom')
      }
    })
    await forkStructuredAgentSession(uncopied.value, { sessionId: SOURCE.sessionId })
    expect(uncopied.value.discardCopy).not.toHaveBeenCalled()
  })

  it('keeps a chat the create left durable even when it then refused', async () => {
    const { value } = ports({
      create: async () => {
        throw new Error('tab unconfirmed')
      },
      exists: () => true
    })
    await expect(
      forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
    ).resolves.toEqual({
      ok: true,
      sessionId: 'omp_fork'
    })
  })

  describe('across harness segments', () => {
    const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' }
    let ordinal = 0

    function key(clientMessageId: string): string {
      return agentJournalItemKey({ provider: 'quirky', clientMessageId })
    }

    function row(id: string, body: AgentJournalItemBody): AgentJournalRenderItem {
      ordinal += 1
      return {
        itemId: key(id),
        revision: 1,
        sequence: ordinal,
        observedAt: ordinal,
        body,
        turnScope: { kind: 'thread' }
      }
    }

    const said = (id: string, role: 'user' | 'assistant', text: string) =>
      row(id, { kind: 'message', role, blocks: [{ type: 'text', text }] })

    function switched(from: string, to: string): AgentJournalRenderItem {
      return row('switch:1', {
        kind: 'switch',
        fromAgent: from,
        toAgent: to,
        fromSegmentId: 'seg_claude',
        toSegmentId: 'seg_codex',
        resumed: false,
        permission: null,
        handoff: { state: 'pending' },
        origin: 'switch'
      })
    }

    /** A chat that went Claude to Codex: two Claude turns, the switch, one Codex turn. */
    function claudeThenCodex() {
      const dormant: AgentSessionDormantSegment = {
        segmentId: 'seg_claude',
        provider: 'claude',
        providerHandleChain: [],
        accountHome: CLAUDE_HOME,
        options: { model: 'opus' },
        permissionMode: 'ask',
        endedAtFence: 1,
        endedAfterItemId: key('a2')
      }
      const record: AgentSessionRecord = {
        ...SOURCE,
        sessionId: 'codex_source',
        provider: 'codex',
        liveSegmentId: 'seg_codex',
        dormantSegments: [dormant]
      }
      const items = [
        said('u1', 'user', 'first question'),
        said('a1', 'assistant', 'first answer'),
        said('u2', 'user', 'second question'),
        said('a2', 'assistant', 'second answer'),
        switched('claude', 'codex'),
        said('u3', 'user', 'codex question'),
        said('a3', 'assistant', 'codex answer')
      ]
      return { record, items }
    }

    it('cuts at the chosen response, even before another response in the same turn', async () => {
      const { record, items } = claudeThenCodex()
      items.splice(2, 0, said('after-a1', 'assistant', 'not part of the chosen response'))
      const { value, created: seen } = ports({
        record: () => record,
        isWorking: async () => true,
        snapshot: async () => ({ items, submissions: [] }),
        newSessionId: (_record, agent) => `${agent}_fork`
      })
      await expect(
        forkStructuredAgentSession(value, {
          sessionId: record.sessionId,
          completed: { throughItemId: key('a1') }
        })
      ).resolves.toEqual({ ok: true, sessionId: 'claude_fork', agent: 'claude' })
      expect(seen[0]).toMatchObject({
        activate: false,
        segment: { agent: 'claude', accountHome: CLAUDE_HOME, options: { model: 'opus' } },
        pendingHandoff: { untilItemId: key('a1') }
      })
      expect(seen[0]?.openingItems.map(({ identity }) => agentJournalItemKey(identity))).toEqual([
        key('u1'),
        key('a1'),
        key('fork'),
        key('switch:1')
      ])
      expect(seen[0]).not.toHaveProperty('providerSessionId')
    })

    it('forks the latest finished response but never the current reply', async () => {
      const question = said('u1', 'user', 'first question')
      const answer = said('a1', 'assistant', 'finished answer')
      const receipt = row('turn1', {
        kind: 'turn',
        turnId: 'turn-1',
        userItemId: question.itemId,
        state: 'completed'
      })
      const next = said('u2', 'user', 'do not copy my follow-up')
      const partial = said('a2', 'assistant', 'streaming output')
      const running = row('turn2', {
        kind: 'turn',
        turnId: 'turn-2',
        userItemId: next.itemId,
        state: 'running'
      })
      const items = [
        question,
        receipt,
        { ...answer, turnScope: { kind: 'turn' as const, turnItemId: receipt.itemId } },
        next,
        running,
        { ...partial, turnScope: { kind: 'turn' as const, turnItemId: running.itemId } }
      ]
      const { value, created: seen } = ports({
        isWorking: async () => true,
        snapshot: async () => ({ items, submissions: [] })
      })
      await expect(
        forkStructuredAgentSession(value, {
          sessionId: SOURCE.sessionId,
          completed: {}
        })
      ).resolves.toMatchObject({ ok: true })
      expect(seen[0]?.openingItems.at(-2)?.body).toMatchObject({ fromItemId: answer.itemId })
      expect(
        seen[0]?.openingItems.map(({ identity }) => agentJournalItemKey(identity))
      ).not.toContain(next.itemId)

      await expect(
        forkStructuredAgentSession(
          {
            ...value,
            snapshot: async () => ({ items: items.slice(3), submissions: [] })
          },
          { sessionId: SOURCE.sessionId, completed: {} }
        )
      ).resolves.toEqual({ ok: false, reason: 'busy' })
      expect(seen).toHaveLength(1)
    })

    it('forks an inherited reply from the original chat, and refuses if the original is gone', async () => {
      const items = [
        said('u1', 'user', 'original question'),
        said('a1', 'assistant', 'original answer')
      ]
      const first = ports({ snapshot: async () => ({ items, submissions: [] }) })
      await forkStructuredAgentSession(first.value, { sessionId: SOURCE.sessionId, completed: {} })
      const fork = created(first.created[0]!)
      const again = ports({
        record: (id) =>
          id === fork.record.sessionId ? fork.record : id === SOURCE.sessionId ? SOURCE : null,
        snapshot: async (id) => ({
          items: id === fork.record.sessionId ? fork.items : items,
          submissions: []
        }),
        newSessionId: () => 'omp_grandchild'
      })
      const request = { sessionId: fork.record.sessionId, completed: { throughItemId: key('a1') } }
      await expect(forkStructuredAgentSession(again.value, request)).resolves.toMatchObject({
        ok: true
      })
      expect(again.created[0]?.openingItems.at(-2)?.body).toMatchObject({
        fromSessionId: SOURCE.sessionId,
        fromItemId: key('a1')
      })
      await expect(
        forkStructuredAgentSession(
          {
            ...again.value,
            record: (id) => (id === fork.record.sessionId ? fork.record : null)
          },
          request
        )
      ).resolves.toEqual({ ok: false, reason: 'original-unavailable' })
    })

    it.each([
      { executionHostId: 'runtime:test-host' as const },
      { workspaceId: 'repo_1::/tmp/wt-b' }
    ])(
      'refuses inherited history that points outside the admitted owner (%j)',
      async (location) => {
        const inherited = [
          said('u1', 'user', 'same item identity'),
          said('a1', 'assistant', 'local copy'),
          row('fork', { kind: 'fork', fromSessionId: 'other-owner' }),
          {
            ...switched('omp', 'omp'),
            body: {
              kind: 'switch' as const,
              fromAgent: 'omp',
              toAgent: 'omp',
              fromSegmentId: 'seg_omp',
              toSegmentId: 'seg_omp',
              resumed: false,
              permission: null,
              handoff: { state: 'pending' as const },
              origin: 'fork' as const
            }
          }
        ]
        const other: AgentSessionRecord = {
          ...SOURCE,
          sessionId: 'other-owner',
          conversationName: 'Not admitted',
          location: { ...SOURCE.location, ...location }
        }
        const snapshot = vi.fn(async () => ({ items: inherited, submissions: [] }))
        const { value, created: seen } = ports({
          record: (id) =>
            id === SOURCE.sessionId ? SOURCE : id === other.sessionId ? other : null,
          snapshot
        })
        await expect(
          forkStructuredAgentSession(value, {
            sessionId: SOURCE.sessionId,
            completed: { throughItemId: key('a1') }
          })
        ).resolves.toEqual({ ok: false, reason: 'original-unavailable' })
        expect(snapshot.mock.calls).toEqual([[SOURCE.sessionId]])
        expect(seen).toEqual([])
      }
    )

    it('does not fork across a context clear', async () => {
      const items = [
        said('u1', 'user', 'old question'),
        said('a1', 'assistant', 'old answer'),
        row('clear', {
          kind: 'status',
          text: 'Cleared',
          contextClear: { operationId: 'clear', afterFence: 1, clearedAt: 1 }
        })
      ]
      const { value, created: seen } = ports({ snapshot: async () => ({ items, submissions: [] }) })
      await expect(
        forkStructuredAgentSession(value, {
          sessionId: SOURCE.sessionId,
          completed: { throughItemId: key('a1') }
        })
      ).resolves.toEqual({ ok: false, reason: 'no-response' })
      expect(seen).toEqual([])
    })

    it('opens a chat on the harness that made a pre-switch turn, seeded up to that turn', async () => {
      const { record, items } = claudeThenCodex()
      const copy = vi.fn(async () => ({ providerSessionId: 'copy-1' }))
      const { value, created } = ports({
        record: () => record,
        history: async () => items,
        copy,
        newSessionId: (_record, agent) => `${agent}_fork`
      })
      const result = await forkStructuredAgentSession(value, {
        sessionId: record.sessionId,
        fromItemId: key('u1')
      })
      expect(result).toEqual({ ok: true, sessionId: 'claude_fork' })
      expect(copy).not.toHaveBeenCalled()
      const [input] = created
      expect(input?.segment).toEqual({
        agent: 'claude',
        accountHome: CLAUDE_HOME,
        options: { model: 'opus' },
        permissionMode: 'ask'
      })
      expect(input).not.toHaveProperty('providerSessionId')
      expect(input?.pendingHandoff).toMatchObject({
        kind: 'full',
        sinceItemId: null,
        untilItemId: key('a1')
      })
      expect(input?.openingItems.map((entry) => entry.body.kind)).toEqual([
        'message',
        'message',
        'fork',
        'switch'
      ])
      const opening = input?.openingItems.at(-1)
      expect(opening?.body).toMatchObject({ kind: 'switch', origin: 'fork', toAgent: 'claude' })
      expect(agentJournalItemKey(opening!.identity)).toBe(input?.pendingHandoff?.switchItemId)
    })

    it('copies natively when the turn belongs to the live segment and its agent copies', async () => {
      const { record, items } = claudeThenCodex()
      const { value, created } = ports({
        record: () => record,
        history: async () => items,
        canCopy: () => true,
        copy: async () => ({ providerSessionId: 'copy-1', codexForkPermissionMode: 'ask' })
      })
      await forkStructuredAgentSession(value, {
        sessionId: record.sessionId,
        fromItemId: key('u3')
      })
      expect(created[0]).toMatchObject({ providerSessionId: 'copy-1' })
      expect(created[0]?.adoptedHistorySuffix?.body.kind).toBe('fork')
    })

    it('seeds a live-segment turn when its agent has no native copy', async () => {
      const { record, items } = claudeThenCodex()
      const { value, created } = ports({
        record: () => record,
        history: async () => items,
        canCopy: () => false,
        newSessionId: (_record, agent) => `${agent}_fork`
      })
      const result = await forkStructuredAgentSession(value, {
        sessionId: record.sessionId,
        fromItemId: key('u3')
      })
      expect(result).toEqual({ ok: true, sessionId: 'codex_fork' })
      expect(created[0]?.segment?.agent).toBe('codex')
      expect(created[0]?.pendingHandoff?.untilItemId).toBe(key('a3'))
    })

    it('seeds the whole history when no turn is named and the agent cannot copy', async () => {
      const { record, items } = claudeThenCodex()
      const { value, created } = ports({
        record: () => record,
        history: async () => items,
        canCopy: () => false
      })
      await forkStructuredAgentSession(value, { sessionId: record.sessionId })
      expect(created[0]?.pendingHandoff?.untilItemId).toBe(key('a3'))
    })

    it('seeds a pre-switch turn even when its agent copies natively, since its segment is not live', async () => {
      const { record, items } = claudeThenCodex()
      const { value, created } = ports({
        record: () => record,
        history: async () => items,
        canCopy: () => true
      })
      await forkStructuredAgentSession(value, {
        sessionId: record.sessionId,
        fromItemId: key('u2')
      })
      expect(created[0]).not.toHaveProperty('providerSessionId')
      expect(created[0]?.pendingHandoff?.untilItemId).toBe(key('a2'))
    })

    /** The record and journal a seeded fork's create leaves behind, as the host would hold them. */
    function created(input: CreatedFork) {
      const base = input.record
      const record: AgentSessionRecord = {
        ...base,
        sessionId: input.sessionId,
        provider: input.segment!.agent,
        accountHome: input.segment!.accountHome,
        liveSegmentId: input.liveSegmentId!,
        dormantSegments: input.dormantSegments ?? [],
        ...(input.pendingHandoff ? { pendingHandoff: input.pendingHandoff } : {})
      }
      const items = input.openingItems.map((entry, index): AgentJournalRenderItem => ({
        itemId: agentJournalItemKey(entry.identity),
        revision: 1,
        sequence: index + 1,
        observedAt: index + 1,
        body: entry.body,
        ...(entry.turnScope ? { turnScope: entry.turnScope } : {})
      }))
      return { record, items }
    }

    it('keeps who made each copied turn, so the new chat hands the history off under the right names', async () => {
      const { record, items } = claudeThenCodex()
      const { value, created: seen } = ports({
        record: () => record,
        history: async () => items,
        canCopy: () => false,
        newSessionId: (_record, agent) => `${agent}_fork`
      })
      await forkStructuredAgentSession(value, {
        sessionId: record.sessionId,
        fromItemId: key('u3')
      })
      const fork = created(seen[0]!)
      const switches = fork.items.flatMap(({ body }) => (body.kind === 'switch' ? [body] : []))
      expect(switches.map((body) => [body.fromAgent, body.toAgent, body.origin])).toEqual([
        ['claude', 'codex', 'switch'],
        ['codex', 'codex', 'fork']
      ])
      expect(switches.every((body) => body.toSegmentId !== 'seg_codex')).toBe(true)
      expect(fork.record.dormantSegments?.map((segment) => segment.segmentId)).toEqual([
        'seg_claude'
      ])
      expect(fork.record.dormantSegments?.[0]?.providerHandleChain).toEqual([])
      const handoff = buildPendingHarnessHandoff({
        items: fork.items,
        pending: fork.record.pendingHandoff!,
        agent: 'codex',
        model: undefined,
        transcriptPath: '/tmp/full.md'
      })
      expect(handoff.text).toContain('Claude: first answer')
      expect(handoff.text).toContain('Claude: second answer')
      expect(handoff.text).toContain('Codex: codex answer')
    })

    it('forks again from any turn the seeded copy carries', async () => {
      const { record, items } = claudeThenCodex()
      const first = ports({
        record: () => record,
        history: async () => items,
        canCopy: () => false,
        newSessionId: (_record, agent) => `${agent}_fork`
      })
      await forkStructuredAgentSession(first.value, {
        sessionId: record.sessionId,
        fromItemId: key('u3')
      })
      const fork = created(first.created[0]!)
      expect(segmentOfItem(fork.items, fork.record, key('u3'))).toMatchObject({
        agent: 'codex',
        live: true
      })
      for (const [turn, agent] of [
        ['u3', 'codex'],
        ['u1', 'claude']
      ] as const) {
        const again = ports({
          record: () => fork.record,
          history: async () => fork.items,
          canCopy: () => false,
          newSessionId: (_record, picked) => `${picked}_again`
        })
        await expect(
          forkStructuredAgentSession(again.value, {
            sessionId: fork.record.sessionId,
            fromItemId: key(turn)
          })
        ).resolves.toEqual({ ok: true, sessionId: `${agent}_again` })
      }
    })

    it('forks again from a copied turn of a chat that never switched', async () => {
      const items = [said('u1', 'user', 'question'), said('a1', 'assistant', 'answer')]
      const first = ports({ canCopy: () => false, history: async () => items })
      await forkStructuredAgentSession(first.value, { sessionId: SOURCE.sessionId })
      const fork = created(first.created[0]!)
      const again = ports({
        record: () => fork.record,
        history: async () => fork.items,
        canCopy: () => false
      })
      await expect(
        forkStructuredAgentSession(again.value, {
          sessionId: fork.record.sessionId,
          fromItemId: key('u1')
        })
      ).resolves.toEqual({ ok: true, sessionId: 'omp_fork' })
    })

    it('opens a fork of a forked chat with one fork row, naming its direct source', async () => {
      const forkRow = row('fork', {
        kind: 'fork',
        fromSessionId: 'grandparent_chat',
        fromItemId: key('g1')
      })
      const items = [forkRow, said('u1', 'user', 'question'), said('a1', 'assistant', 'answer')]
      const { value, created: seen } = ports({
        canCopy: () => false,
        history: async () => items
      })
      await forkStructuredAgentSession(value, {
        sessionId: SOURCE.sessionId,
        fromItemId: key('u1')
      })
      const forks = seen[0]!.openingItems.filter(({ body }) => body.kind === 'fork')
      expect(forks.map(({ body }) => body)).toEqual([
        {
          kind: 'fork',
          fromSessionId: SOURCE.sessionId,
          fromItemId: key('u1'),
          fromTitle: 'Parser work'
        }
      ])
      expect(seen[0]!.openingItems.at(-2)?.body.kind).toBe('fork')
      expect(seen[0]!.pendingHandoff?.untilItemId).toBe(key('a1'))
    })

    it('falls back to a fresh start when the source holds only its own fork row', async () => {
      const items = [row('fork', { kind: 'fork', fromSessionId: 'grandparent_chat' })]
      const { value, created: seen } = ports({ canCopy: () => false, history: async () => items })
      await forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
      expect(seen[0]?.pendingHandoff).toBeUndefined()
      expect(seen[0]?.openingItems.map(({ body }) => body.kind)).toEqual(['fork', 'switch'])
    })

    describe('recording the handoff a seeded fork owes', () => {
      const items = [said('u1', 'user', 'question'), said('a1', 'assistant', 'answer')]

      it('writes the handoff with the create, so a chat the create left durable already owes it', async () => {
        const create = vi.fn(async () => {
          throw new Error('tab unconfirmed')
        })
        const { value } = ports({
          canCopy: () => false,
          history: async () => items,
          create,
          exists: () => true
        })
        await expect(
          forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
        ).resolves.toEqual({ ok: true, sessionId: 'omp_fork' })
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({
            sessionId: 'omp_fork',
            seed: expect.objectContaining({
              pendingHandoff: expect.objectContaining({ untilItemId: key('a1') })
            })
          })
        )
      })

      it('does not use prompt text as a missing source title', async () => {
        const { conversationName: _name, ...unnamed } = SOURCE
        const { value, created } = ports({
          record: () => unnamed,
          history: async () => items
        })
        await forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
        expect(created[0]?.seed).toBeUndefined()
        expect(created[0]?.adoptedHistorySuffix?.body).toEqual({
          kind: 'fork',
          fromSessionId: SOURCE.sessionId
        })
      })
    })

    it('fails when the segment that made the turn is no longer recorded', async () => {
      const { record, items } = claudeThenCodex()
      const { value, created } = ports({
        record: () => ({ ...record, dormantSegments: [] }),
        history: async () => items
      })
      await expect(
        forkStructuredAgentSession(value, {
          sessionId: record.sessionId,
          fromItemId: key('u1')
        })
      ).resolves.toEqual({ ok: false, reason: 'failed' })
      expect(created).toEqual([])
    })
  })
})

describe('structuredChatCopiesConversation', () => {
  // the router reads only whether an agent's adapter has `copyConversation`
  const adapter = (extra: Partial<StructuredAgentSessionAdapter> = {}) => ({
    acquire: vi.fn(),
    open: vi.fn(),
    releaseAcquisition: vi.fn(),
    hasOwnedAcquisition: () => false,
    dispatch: vi.fn(),
    cancelTurn: vi.fn(),
    answerPrompt: vi.fn(),
    setOption: vi.fn(),
    ...extra
  })
  const claudeChat = (withConversation: boolean): AgentSessionRecord => ({
    ...SOURCE,
    sessionId: 'claude_source',
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/work/.claude' },
    providerHandleChain: withConversation
      ? [
          {
            linkId: 'link-1',
            handle: claudeProviderHandle('provider-session-1', null),
            origin: 'created',
            mintedAtFence: 1,
            observedAt: 1
          }
        ]
      : []
  })
  const copyConversation = vi.fn(async () => ({ sessionId: 'copy-1' }))

  it('copies a Claude chat with a conversation, and a Codex chat only once its adapter copies', () => {
    const before = claudeAndCodexRouter(
      { claude: adapter({ copyConversation }), codex: adapter() },
      async () => {}
    )
    const after = claudeAndCodexRouter(
      { claude: adapter({ copyConversation }), codex: adapter({ copyConversation }) },
      async () => {}
    )
    const codexChat = { ...claudeChat(true), provider: 'codex' as const }

    expect(structuredChatCopiesConversation(before, claudeChat(true))).toBe(true)
    expect(structuredChatCopiesConversation(before, claudeChat(false))).toBe(false)
    expect(structuredChatCopiesConversation(before, codexChat)).toBe(false)
    expect(structuredChatCopiesConversation(after, codexChat)).toBe(true)
  })
})
