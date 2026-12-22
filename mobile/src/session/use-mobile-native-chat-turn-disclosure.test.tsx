import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnScope
} from '../../../src/shared/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session-journal-item-key'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import { mountHook } from '../test-support/mounted-react'
import { mountDisclosure, textRow } from './mobile-native-chat-turn-disclosure-mount.test-fixture'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'

const userRow = (id: string) => textRow('user', id)
const answerRow = (id: string) => textRow('assistant', id)

/** A row the agent worked in, which a settled turn folds away. */
function workRow(id: string): NativeChatMessage {
  return {
    ...answerRow(id),
    blocks: [{ type: 'tool-call', name: 'Bash', input: { command: 'ls' }, state: 'completed' }]
  }
}

const running = (startedAt: number) => ({ startedAt, thinking: false, workedSeconds: null })
const worked = (startedAt: number, workedSeconds: number) => ({
  startedAt,
  thinking: false,
  workedSeconds
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useMobileNativeChatTurnDisclosure', () => {
  it('does not scan bridge-lane transcripts', () => {
    const messages = [textRow('user', 'u1', 'go')]
    const findLastIndex = vi.spyOn(messages, 'findLastIndex')
    const slice = vi.spyOn(messages, 'slice')
    const filter = vi.spyOn(messages, 'filter')
    const map = vi.spyOn(messages, 'map')

    mountDisclosure({ messages, enabled: false })

    expect(findLastIndex).not.toHaveBeenCalled()
    expect(slice).not.toHaveBeenCalled()
    expect(filter).not.toHaveBeenCalled()
    expect(map).not.toHaveBeenCalled()
  })

  it('keeps a settled turn handler stable for NUL-delimited scope keys', () => {
    // A turn offers its stub only when it folds something away, as on desktop.
    const messages = [userRow('u1'), workRow('a1'), answerRow('a2'), userRow('u2'), answerRow('a3')]
    const view = mountDisclosure({ messages, enabled: true })
    vi.setSystemTime(6_000)
    view.show({ messages, enabled: true, isWorking: false })
    const first = view.disclosure.resolveRow(1, messages[1]!)

    const refreshed = [...messages]
    view.show({ messages: refreshed, enabled: true, isWorking: false })
    const second = view.disclosure.resolveRow(1, refreshed[1]!)

    // The stub row carries the key; the handler stays stable so rows keep their memo.
    expect(first.turnKey).toBe('u1')
    expect(second.turnKey).toBe('u1')
    const firstHandler = view.disclosure.onToggleTurn
    expect(firstHandler).toBeTypeOf('function')
    view.show({ messages: [...refreshed], enabled: true, isWorking: false })
    expect(view.disclosure.onToggleTurn).toBe(firstHandler)
  })

  it('shows the host-recorded duration over the locally observed one', () => {
    const messages = [userRow('u1'), workRow('a1')]
    const view = mountDisclosure({ messages, enabled: true })
    // Locally this turn ran 5s; the host says 3m 17s and the host wins.
    vi.setSystemTime(6_000)
    const settledTurns = new Map([['u1', { startedAt: 500, workedSeconds: 197 }]])
    view.show({ messages, enabled: true, isWorking: false, settledTurns })
    // The footer closes the turn, and a turn with no reply never offers a stub.
    const row = view.disclosure.resolveRow(1, messages[1]!)
    expect(row.turnStatus).toEqual(worked(500, 197))
    expect(row.turnEnding).toBe('no-reply')
    expect(row.turnKey).toBeUndefined()
  })

  it('keeps the footer on every render until it settles in place', () => {
    const messages = [userRow('u1')]
    const seen: unknown[] = []
    // Read during each render, so a later pass cannot paper over a blank frame.
    const hook = mountHook<boolean, void>((isWorking) => {
      const disclosure = useMobileNativeChatTurnDisclosure({
        messages,
        enabled: true,
        isWorking,
        scopeKey: 'host\0worktree\0tab-a'
      })
      seen.push(disclosure.liveFooter?.status ?? disclosure.resolveRow(0, messages[0]!).turnStatus)
    }, true)
    vi.setSystemTime(6_000)
    seen.length = 0
    // No host duration for this turn: the settle is stamped locally, one pass later.
    hook.rerender(false)
    expect(seen).not.toContain(null)
    expect(seen.at(-1)).toEqual(worked(1_000, 5))
  })

  it('suppresses local duration when the host explicitly cannot verify the end', () => {
    const messages = [userRow('u1')]
    const view = mountDisclosure({ messages, enabled: true })
    vi.setSystemTime(60_000)
    view.show({ messages, enabled: true, isWorking: false, settledTurns: new Map([['u1', null]]) })
    expect(view.disclosure.resolveRow(0, messages[0]!).turnStatus).toBeNull()
  })

  describe('keeps the live footer on the turn that opened the running turn, not a mid-turn send', () => {
    const tool: NativeChatMessage = {
      ...answerRow('tool-a'),
      blocks: [
        { type: 'tool-call', name: 'Bash', input: { command: 'sleep 15' }, state: 'running' }
      ]
    }
    const messages = [userRow('A'), tool, userRow('B')]
    const item = (
      itemId: string,
      sequence: number,
      body: AgentJournalItemBody,
      turnScope?: AgentJournalTurnScope
    ): AgentJournalRenderItem => ({
      itemId,
      revision: 0,
      sequence,
      observedAt: sequence,
      body,
      ...(turnScope ? { turnScope } : {})
    })
    const user = (id: string, sequence: number, turnScope?: AgentJournalTurnScope) =>
      item(
        id,
        sequence,
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: id }] },
        turnScope
      )
    const turn = (
      turnId: string,
      sequence: number,
      state: 'running' | 'interrupted',
      userItemId: string,
      turnScope?: AgentJournalTurnScope
    ) => item(turnId, sequence, { kind: 'turn', turnId, state, userItemId }, turnScope)
    const toolItem = (sequence: number, turnScope?: AgentJournalTurnScope) =>
      item(
        'tool-a',
        sequence,
        { kind: 'tool-call', name: 'Bash', input: { command: 'sleep 15' }, state: 'running' },
        turnScope
      )
    const t1 = { kind: 'turn', turnItemId: 't1' } as const
    const thread = { kind: 'thread' } as const
    const journalProps = (items: AgentJournalRenderItem[], workingStartedAt: number) => ({
      messages,
      enabled: true,
      workingStartedAt,
      turnJournal: { items, submissions: [] }
    })
    const aSettled = new Map([['A', { startedAt: 5_000, workedSeconds: 17 }]])

    it("on a host that states each row's turn, the steered message and the work are one live turn", () => {
      vi.setSystemTime(10_000)
      // B was handed over while A's turn runs, so the host scopes it to that turn.
      const whileA = [
        user('A', 1, thread),
        turn('t1', 2, 'running', 'A', thread),
        toolItem(3, t1),
        user('B', 4, t1)
      ]
      const view = mountDisclosure(journalProps(whileA, 5_000))
      let rows = view.rows(messages)
      expect(view.disclosure.liveFooter?.status).toEqual(running(5_000))
      expect(rows.map((row) => row.turnEnding)).toEqual([undefined, undefined, undefined])
      expect(rows.map((row) => row.activeTurnIsWorking)).toEqual([true, true, true])

      // B's own turn opens: A takes the host's settled duration, B counts from A's end.
      const whileB = [
        user('A', 1, thread),
        turn('t1', 2, 'interrupted', 'A', thread),
        toolItem(3, t1),
        user('B', 4, t1),
        turn('t2', 5, 'running', 'B', thread)
      ]
      view.show({ ...journalProps(whileB, 22_000), settledTurns: aSettled })
      rows = view.rows(messages)
      const [, rowTool, rowB] = rows
      // A's footer sits on its last drawn row; B's is the live one.
      expect(rowTool!.turnStatus).toEqual(worked(5_000, 17))
      expect(view.disclosure.liveFooter?.status).toEqual(running(22_000))
      expect(rowB!.turnEnding).toBeUndefined()
      expect(rowB!.activeTurnIsWorking).toBe(true)
      expect(rowTool!.activeTurnIsWorking).toBe(false)
    })

    it("a queued card's Steer joins the running turn: no footer of its own, and live with it", () => {
      // Steer hands the draft over under a fresh submission id while A's turn runs; the
      // submission names the card it came from.
      const steerId = agentJournalSubmissionKey('hand-off-1')
      const steered = [userRow('A'), tool, userRow(steerId)]
      const view = mountDisclosure({
        messages: steered,
        enabled: true,
        workingStartedAt: 5_000,
        turnJournal: {
          items: [
            user('A', 1, thread),
            turn('t1', 2, 'running', 'A', thread),
            toolItem(3, t1),
            user(steerId, 4, t1)
          ],
          submissions: [
            {
              clientMessageId: 'hand-off-1',
              queuedMessageId: 'draft-1',
              fence: 1,
              payloadFingerprint: 'fp',
              dispatchState: 'pending',
              providerItemId: null,
              reason: null,
              submittedAt: 4,
              resolvedAt: null
            }
          ]
        }
      })
      const [, , rowSteer] = view.rows(steered)
      expect(view.disclosure.liveFooter?.status).not.toBeNull()
      expect(rowSteer!.turnEnding).toBeUndefined()
      expect(rowSteer!.activeTurnIsWorking).toBe(true)
    })

    it('on a host that states no turn, the footer and liveness follow the running record by journal order', () => {
      vi.setSystemTime(10_000)
      const whileA = [user('A', 1), turn('t1', 2, 'running', 'A'), toolItem(3), user('B', 4)]
      const view = mountDisclosure(journalProps(whileA, 5_000))
      let [, rowTool, rowB] = view.rows(messages)
      expect(view.disclosure.liveFooter?.status).toEqual(running(5_000))
      expect(rowB!.turnEnding).toBeUndefined()
      // Liveness follows the owning turn: A's tool row stays live while B waits.
      expect(rowTool!.activeTurnIsWorking).toBe(true)
      expect(rowB!.activeTurnIsWorking).toBe(false)

      const whileB = [
        user('A', 1),
        turn('t1', 2, 'interrupted', 'A'),
        toolItem(3),
        user('B', 4),
        turn('t2', 5, 'running', 'B')
      ]
      view.show({ ...journalProps(whileB, 22_000), settledTurns: aSettled })
      ;[, rowTool, rowB] = view.rows(messages)
      expect(rowTool!.turnStatus).toEqual(worked(5_000, 17))
      expect(view.disclosure.liveFooter?.status).toEqual(running(22_000))
      expect(rowB!.turnEnding).toBeUndefined()
    })
  })

  it('keeps a long message of yours open per message, so a recycled row reopens it', () => {
    const messages = [userRow('u1'), userRow('u2')]
    const view = mountDisclosure({ messages, enabled: false })
    const before = view.disclosure.resolveRow(0, messages[0]!)
    expect(before.userMessageOpen).toBe(false)
    act(() => before.onToggleUserMessage('u1'))
    expect(view.rows(messages).map((row) => row.userMessageOpen)).toEqual([true, false])
  })

  it('keeps at most the latest 128 turns expanded', () => {
    let messages = [userRow('u0')]
    const view = mountDisclosure({ messages, enabled: true })
    for (let index = 0; index < 129; index++) {
      messages = index === 0 ? messages : messages.concat(userRow(`u${index}`))
      vi.setSystemTime(index * 2_000)
      view.show({ messages, enabled: true })
      vi.setSystemTime(index * 2_000 + 1_000)
      view.show({ messages, enabled: true, isWorking: false })
      const disclosure = view.disclosure
      act(() => disclosure.onToggleTurn(`u${index}`))
    }

    const expanded = view.rows(messages).map((row) => row.turnExpanded)
    expect(expanded.filter(Boolean)).toHaveLength(128)
    expect(expanded[0]).toBe(false)
    expect(expanded[128]).toBe(true)
  })

  it('keeps a turn the provider opened live while it runs, and the turn before it settled', () => {
    let sequence = 0
    const entry = (
      itemId: string,
      body: AgentJournalItemBody,
      turnScope: AgentJournalTurnScope = { kind: 'thread' }
    ): AgentJournalRenderItem => {
      sequence += 1
      return { itemId, revision: 0, sequence, observedAt: sequence, body, turnScope }
    }
    const said = (itemId: string, turnItemId: string) =>
      entry(
        itemId,
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] },
        { kind: 'turn', turnItemId }
      )
    const items = [
      entry('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }),
      entry('t1', { kind: 'turn', turnId: 't1', state: 'completed', userItemId: 'u1' }),
      said('a1', 't1'),
      entry('wake', { kind: 'turn', turnId: 'wake', state: 'running', userItemId: 'claude:wake' }),
      said('wake-note', 'wake')
    ]
    const messages = [userRow('u1'), answerRow('a1'), answerRow('wake-note')]
    const view = mountDisclosure({
      messages,
      enabled: true,
      settledTurns: new Map([['u1', { startedAt: 500, workedSeconds: 4 }]]),
      turnJournal: { items, submissions: [] }
    })
    const rows = view.rows(messages)
    expect(rows.map((row) => row.activeTurnIsWorking)).toEqual([false, false, true])
    expect(rows[1]!.turnStatus?.workedSeconds).toBe(4)
    expect(view.disclosure.liveFooter).toMatchObject({ turnKey: 'wake', ending: 'running' })
  })

  it('draws the live footer on a turn whose record and opening message are not loaded', () => {
    // The newest rows of a long turn; its record is above the page, named only by the host.
    const items: AgentJournalRenderItem[] = ['a300', 'a301'].map((itemId, index) => ({
      itemId,
      revision: 0,
      sequence: 300 + index,
      observedAt: 300 + index,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] },
      turnScope: { kind: 'turn', turnItemId: 'turn-record' }
    }))
    const messages = items.map((item) => answerRow(item.itemId))
    const rowsWith = (latestTurn: NativeChatTurnJournal['latestTurn']) => {
      const view = mountDisclosure({
        messages,
        enabled: true,
        workingStartedAt: 1_000,
        turnJournal: { items, submissions: [], latestTurn }
      })
      const result = { rows: view.rows(messages), live: view.disclosure.liveFooter }
      view.unmount()
      return result
    }

    const hosted = rowsWith({
      itemId: 'turn-record',
      observedAt: 1,
      turn: { turnId: 'turn-1', state: 'running', startedAt: 1_000, userItemId: 'user-1' }
    })
    expect(hosted.live?.status).toMatchObject({ startedAt: 1_000 })
    expect(hosted.rows.map((row) => row.activeTurnIsWorking)).toEqual([true, true])

    // From the loaded rows alone, nothing names the turn, so no footer draws.
    expect(rowsWith(undefined).live).toBeNull()
  })
})

describe('the open reasoning block the live line discloses', () => {
  const block = (id: string, state: 'running' | 'completed'): NativeChatMessage => ({
    ...textRow('reasoning', id, `${id} weighs two approaches`),
    state
  })

  it('hides only that block, and lands it open once it ends if the reader opened it live', () => {
    const prompt = userRow('u1')
    const view = mountDisclosure({
      messages: [prompt, block('r-1', 'running')],
      enabled: true,
      thinking: true
    })
    const latest = () => view.disclosure
    expect(latest().liveLine).toMatchObject({
      reasoning: { message: { id: 'r-1' } },
      reasoningExpanded: false
    })
    expect(latest().resolveRow(1, block('r-1', 'running')).reasoningIsLive).toBe(true)
    act(() => latest().onToggleReasoning('reasoning:r-1'))
    expect(latest().liveLine?.reasoningExpanded).toBe(true)

    // Closed while the turn works on: the line discloses nothing, and the row draws open.
    view.show({ messages: [prompt, block('r-1', 'completed')], enabled: true, thinking: false })
    expect(latest().liveLine).toMatchObject({ reasoning: null })
    const row = latest().resolveRow(1, block('r-1', 'completed'))
    expect(row).toMatchObject({ reasoningIsLive: false, reasoningExpanded: true })

    // The next block starts collapsed.
    view.show({
      messages: [prompt, block('r-1', 'completed'), block('r-2', 'running')],
      enabled: true,
      thinking: true
    })
    expect(latest().liveLine).toMatchObject({
      reasoning: { message: { id: 'r-2' } },
      reasoningExpanded: false
    })
  })

  it('discloses nothing, and hides nothing, while a prompt takes the line', () => {
    const view = mountDisclosure({
      messages: [userRow('u1'), block('r-1', 'running')],
      enabled: true,
      thinking: true,
      lineYields: true
    })
    expect(view.disclosure.liveLine).toBeNull()
    expect(view.disclosure.resolveRow(1, block('r-1', 'running')).reasoningIsLive).toBe(false)
  })
})

describe('useMobileNativeChatTurnDisclosure growing row', () => {
  it('marks no row while a prompt is open', () => {
    const messages = [userRow('u1'), answerRow('a1')]
    const view = mountDisclosure({ messages, enabled: true, lineYields: true })
    expect(view.disclosure.resolveRow(1, messages[1]!).mayStillGrow).toBe(false)
  })

  it('marks only the newest assistant row, even when a user row follows it', () => {
    const messages = [userRow('u1'), answerRow('a1'), answerRow('a2'), userRow('u2')]
    const view = mountDisclosure({ messages, enabled: true })
    expect(view.rows(messages).map((row) => row.mayStillGrow)).toEqual([false, false, true, false])
  })

  it('puts only the terminal-backed streaming row in the live turn', () => {
    const messages = [userRow('u1'), answerRow('a1'), answerRow('streaming')]
    const view = mountDisclosure({ messages, enabled: false })
    expect(view.rows(messages).map((row) => row.activeTurnIsWorking)).toEqual([false, false, true])
  })
})
