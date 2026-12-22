import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../src/shared/agent-session-journal-types'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import { mountDisclosure, textRow } from './mobile-native-chat-turn-disclosure-mount.test-fixture'

const userRow = (id: string) => textRow('user', id)
const agentRow = (id: string, text?: string) => textRow('assistant', id, text)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useMobileNativeChatTurnDisclosure with a turn journal', () => {
  /** A journal of `entries` in order, each naming the turn it belongs to (null for none). With
   *  `statesScope` false the rows carry no scope, as an older host writes them. */
  function journalOf(
    entries: readonly [itemId: string, body: AgentJournalItemBody, turnItemId: string | null][],
    statesScope: boolean
  ): NativeChatTurnJournal {
    return {
      items: entries.map(([itemId, body, turnItemId], index) => ({
        itemId,
        revision: 0,
        sequence: index + 1,
        observedAt: index + 1,
        body,
        ...(statesScope
          ? {
              turnScope: turnItemId
                ? { kind: 'turn' as const, turnItemId }
                : { kind: 'thread' as const }
            }
          : {})
      })),
      submissions: []
    }
  }
  const said = (role: 'user' | 'assistant'): AgentJournalItemBody => ({
    kind: 'message',
    role,
    blocks: []
  })
  const record = (
    turnId: string,
    state: 'running' | 'completed',
    userItemId: string
  ): AgentJournalItemBody => ({ kind: 'turn', turnId, state, userItemId })
  const hosts = [
    ['states each row’s turn', true],
    ['states no scope', false]
  ] as const

  it.each(hosts)(
    "keeps a running turn's rows live across a mid-turn send the host folded in, on a host that %s",
    (_host, statesScope) => {
      const tool = (id: string): NativeChatMessage => ({
        ...agentRow(id),
        blocks: [
          { type: 'tool-call', name: 'Bash', input: { command: 'sleep 15' }, state: 'running' }
        ]
      })
      // B lands mid-turn and the tool rows after it are still A's.
      const messages = [userRow('A'), tool('t1'), userRow('B'), tool('t2')]
      const turnJournal = journalOf(
        [
          ['A', said('user'), null],
          ['tA', record('tA', 'running', 'A'), null],
          ['t1', said('assistant'), 'tA'],
          ['B', said('user'), 'tA'],
          ['t2', said('assistant'), 'tA']
        ],
        statesScope
      )
      const view = mountDisclosure({
        messages,
        enabled: true,
        workingStartedAt: 5_000,
        turnJournal
      })
      const [rowA, rowT1, rowB, rowT2] = view.rows(messages)
      expect(view.disclosure.liveFooter?.status).toEqual({
        startedAt: 5_000,
        thinking: false,
        workedSeconds: null
      })
      expect(rowA!.turnEnding).toBeUndefined()
      // The steered bubble shares A's turn but never carries a footer of its own.
      expect(rowB!.turnEnding).toBeUndefined()
      expect(rowT1!.activeTurnIsWorking).toBe(true)
      expect(rowT2!.activeTurnIsWorking).toBe(true)
    }
  )

  it.each(hosts)(
    'closes a provider-opened turn with its footer on its last row, on a host that %s',
    (_host, statesScope) => {
      const messages = [userRow('u1'), agentRow('woke', 'Woke up.')]
      const turnJournal = journalOf(
        [
          ['u1', said('user'), null],
          ['wake', record('wake', 'completed', 'claude:wake'), null],
          ['woke', said('assistant'), 'wake']
        ],
        statesScope
      )
      const view = mountDisclosure({
        messages,
        enabled: true,
        isWorking: false,
        settledTurns: new Map([['wake', { startedAt: 5_000, workedSeconds: 9 }]]),
        turnJournal
      })
      const [rowU1, rowWoke] = view.rows(messages)
      expect(rowU1!.turnStatus).toBeNull()
      expect(rowWoke!.turnStatus).toEqual({ startedAt: 5_000, thinking: false, workedSeconds: 9 })
      expect(rowWoke!.turnEnding).toBe('answer')
    }
  )

  it.each(hosts)(
    "never hands a provider-opened turn's clock to a message sent during it, on a host that %s",
    (_host, statesScope) => {
      // A wake turn runs; B is sent during it and folded in, so B opened nothing.
      const messages = [agentRow('w1'), userRow('B'), agentRow('w2')]
      const journal = (state: 'running' | 'completed') =>
        journalOf(
          [
            ['wake', record('wake', state, 'claude:wake'), null],
            ['w1', said('assistant'), 'wake'],
            ['B', said('user'), 'wake'],
            ['w2', said('assistant'), 'wake']
          ],
          statesScope
        )
      const view = mountDisclosure({
        messages,
        enabled: true,
        workingStartedAt: 5_000,
        turnJournal: journal('running'),
        settledTurns: new Map([['wake', null]])
      })
      // The wake turn settles: the host no longer names a running turn.
      vi.setSystemTime(20_000)
      view.show({
        messages,
        enabled: true,
        isWorking: false,
        workingStartedAt: null,
        turnJournal: journal('completed'),
        settledTurns: new Map([['wake', { startedAt: 5_000, workedSeconds: 15 }]])
      })
      const [, rowB, rowW2] = view.rows(messages)
      expect(rowW2!.turnStatus).toEqual({ startedAt: 5_000, thinking: false, workedSeconds: 15 })
      expect(rowB!.turnEnding).toBeUndefined()
    }
  )

  // Claude runs A; B is sent mid-turn and Claude answers it after A. The journal writes B when it
  // is sent, so A's remaining tool run and its answer follow B there, and B's turn opens after them.
  it.each(hosts)(
    "draws A's remaining rows above A's footer, then B's bubble and turn, on a host that %s",
    (_host, statesScope) => {
      vi.setSystemTime(30_000)
      const messages = [
        userRow('A'),
        agentRow('a-tool-1'),
        userRow('B'),
        agentRow('a-tool-2'),
        agentRow('FIRST DONE'),
        agentRow('b-answer')
      ]
      const turnJournal = journalOf(
        [
          ['A', said('user'), null],
          ['tA', record('tA', 'completed', 'A'), null],
          ['a-tool-1', said('assistant'), 'tA'],
          // Handed over while A runs, so the host scopes it to A's turn until its own opens.
          ['B', said('user'), 'tA'],
          ['a-tool-2', said('assistant'), 'tA'],
          ['FIRST DONE', said('assistant'), 'tA'],
          ['tB', record('tB', 'running', 'B'), null],
          ['b-answer', said('assistant'), 'tB']
        ],
        statesScope
      )
      const view = mountDisclosure({
        messages,
        enabled: true,
        workingStartedAt: 29_000,
        settledTurns: new Map([['A', { startedAt: 5_000, workedSeconds: 17 }]]),
        turnJournal
      })
      const drawn = view.disclosure.listMessages.map((entry, index) => {
        const row = view.disclosure.resolveRow(index, entry)
        return [entry.id, row.turnStatus?.workedSeconds, row.activeTurnIsWorking]
      })
      expect(drawn).toEqual([
        ['A', undefined, false],
        ['a-tool-1', undefined, false],
        ['a-tool-2', undefined, false],
        ['FIRST DONE', 17, false],
        ['B', undefined, true],
        ['b-answer', undefined, true]
      ])
      expect(view.disclosure.liveFooter?.status.workedSeconds).toBeNull()
    }
  )
})
