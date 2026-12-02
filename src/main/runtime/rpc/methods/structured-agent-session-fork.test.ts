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
import {
  forkStructuredAgentSession,
  type StructuredAgentSessionForkCreateInput,
  type StructuredAgentSessionForkPorts,
  type StructuredAgentSessionForkSeedInput
} from './structured-agent-session-fork'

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

type CreatedFork = StructuredAgentSessionForkCreateInput &
  Partial<Omit<StructuredAgentSessionForkSeedInput, 'sessionId'>>

function ports(overrides: Partial<StructuredAgentSessionForkPorts> = {}) {
  const created: CreatedFork[] = []
  const value: StructuredAgentSessionForkPorts = {
    record: () => SOURCE,
    isWorking: async () => false,
    canCopy: () => true,
    copy: async () => ({ providerSessionId: 'copy-1' }),
    history: async () => [],
    create: async (input) => {
      created.push(input)
    },
    seed: async ({ sessionId, ...state }) => {
      Object.assign(created.find((entry) => entry.sessionId === sessionId) ?? {}, state)
    },
    discard: vi.fn(async () => undefined),
    exists: () => false,
    rename: vi.fn(async () => undefined),
    newSessionId: () => 'omp_fork',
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

  it('creates the chat from the copy with the fork row first', async () => {
    const { value, created } = ports()
    const result = await forkStructuredAgentSession(value, {
      sessionId: SOURCE.sessionId,
      fromItemId: 'item-9',
      title: 'Fork'
    })
    expect(result).toEqual({ ok: true, sessionId: 'omp_fork' })
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ sessionId: 'omp_fork', providerSessionId: 'copy-1' })
    expect(created[0]?.openingItems[0]?.body).toEqual({
      kind: 'fork',
      fromSessionId: SOURCE.sessionId,
      fromItemId: 'item-9',
      fromTitle: 'Parser work'
    })
    expect(value.rename).toHaveBeenCalledWith('omp_fork', 'Fork')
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
        'fork',
        'message',
        'message',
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
        canCopy: () => true
      })
      await forkStructuredAgentSession(value, {
        sessionId: record.sessionId,
        fromItemId: key('u3')
      })
      expect(created[0]).toMatchObject({ providerSessionId: 'copy-1' })
      expect(created[0]?.openingItems.map((entry) => entry.body.kind)).toEqual(['fork'])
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
      expect(seen[0]!.openingItems[0]?.body.kind).toBe('fork')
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

      it('never reports success, and discards the chat, when the seed cannot be recorded', async () => {
        const { value } = ports({
          canCopy: () => false,
          history: async () => items,
          exists: () => true,
          seed: async () => {
            throw new Error('EIO')
          }
        })
        await expect(
          forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId, title: 'Fork' })
        ).resolves.toEqual({ ok: false, reason: 'failed' })
        expect(value.discard).toHaveBeenCalledWith('omp_fork')
        expect(value.rename).not.toHaveBeenCalled()
      })

      it('still answers failed when the discard itself fails', async () => {
        const { value } = ports({
          canCopy: () => false,
          history: async () => items,
          seed: async () => {
            throw new Error('EIO')
          },
          discard: async () => {
            throw new Error('close failed')
          }
        })
        await expect(
          forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
        ).resolves.toEqual({ ok: false, reason: 'failed' })
      })

      it('seeds a chat the create left durable even when it then refused', async () => {
        const seed = vi.fn(async () => undefined)
        const { value } = ports({
          canCopy: () => false,
          history: async () => items,
          create: async () => {
            throw new Error('tab unconfirmed')
          },
          exists: () => true,
          seed
        })
        await expect(
          forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
        ).resolves.toEqual({ ok: true, sessionId: 'omp_fork' })
        expect(seed).toHaveBeenCalledWith(
          expect.objectContaining({
            sessionId: 'omp_fork',
            pendingHandoff: expect.objectContaining({ untilItemId: key('a1') })
          })
        )
      })

      it('does not seed or discard a native copy', async () => {
        const seed = vi.fn(async () => undefined)
        const { value } = ports({ seed })
        await forkStructuredAgentSession(value, { sessionId: SOURCE.sessionId })
        expect(seed).not.toHaveBeenCalled()
        expect(value.discard).not.toHaveBeenCalled()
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
