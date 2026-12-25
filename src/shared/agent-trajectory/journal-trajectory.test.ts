import { describe, expect, it } from 'vitest'
import { claudeApiRetryRowBody } from '../../main/claude/claude-api-retry-row'
import { codexProviderRetryRowBody } from '../../main/codex/codex-provider-retry-row'
import { codexStreamingJournalItem } from '../../main/codex/codex-structured-item-translation'
import { codexApprovalItem } from '../../main/codex/codex-structured-prompt-items'
import { CODEX_COMMAND_APPROVAL_METHOD } from '../../main/codex/codex-structured-prompt-replies'
import { interruptedCodexItemBody } from '../../main/codex/codex-unfinished-item-body'
import {
  createMemoryTrajectory,
  projectTrajectory,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { AgentJournalItemBody, AgentJournalRenderItem } from '../agent-session-journal-types'
import { rewindUndoItemIdentity, type AgentJournalSwitchItem } from '../agent-session-switch-item'
import { FIXTURE_CHAT, FixtureJournal } from './journal-conformance-fixtures'
import { firstJournalAttempt, journalAttemptAt, readJournalTrajectory } from './journal-trajectory'
import {
  JOURNAL_ROW_LIMIT,
  JOURNAL_STRETCH_LIMIT,
  JOURNAL_TURN_FILE_LIMIT,
  type JournalTrajectory,
  type JournalTrajectoryInput
} from './journal-trajectory-types'

const scope = { project: 'project-1', host: 'local', session: FIXTURE_CHAT, run: 'run-1' }
const FIRST = firstJournalAttempt(FIXTURE_CHAT)

function read(
  items: readonly unknown[],
  input: Partial<JournalTrajectoryInput> = {}
): JournalTrajectory {
  return readJournalTrajectory({
    scope,
    epoch: 'epoch-1',
    items,
    history: { from: 'start', agent: 'codex' },
    ...input
  })
}

const own = (clientMessageId: string) => ({ provider: 'quirky', clientMessageId }) as const
const inTurn = (turnItemId: string) => ({ turnScope: { kind: 'turn', turnItemId } }) as const

function switchBody(
  from: string,
  to: string,
  fields: Partial<AgentJournalSwitchItem> = {}
): AgentJournalSwitchItem {
  return {
    kind: 'switch',
    fromAgent: from,
    toAgent: to,
    fromSegmentId: `segment-${from}`,
    toSegmentId: `segment-${to}`,
    resumed: false,
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch',
    ...fields
  }
}

function workedTurn(journal: FixtureJournal, turnId: string, callId: string): string {
  const turn = journal.turn(turnId, { state: 'running' })
  journal.command(callId, turn, 'success')
  return journal.turn(turnId, { state: 'completed', outcome: 'success' })
}

const revisedSince = (journal: FixtureJournal, before: readonly AgentJournalRenderItem[]) =>
  journal.items.filter((item) => !before.includes(item))

const graphOf = (events: readonly TrajectoryEvent[]) => projectTrajectory(events)

function attemptsOfTurns({ events }: JournalTrajectory): string[] {
  return events.flatMap((event) => (event.type === 'settlement' ? [event.scope.attempt] : []))
}

const toolEnds = ({ events }: JournalTrajectory) =>
  events.flatMap((event) => (event.type === 'tool' && event.phase === 'ended' ? [event] : []))

const launches = ({ events }: JournalTrajectory) =>
  events.flatMap((event) => (event.type === 'launch' ? [event] : []))

async function receive(...reads: readonly JournalTrajectory[]) {
  const consumer = createMemoryTrajectory()
  const statuses: string[][] = []
  for (const { events } of reads) {
    statuses.push((await consumer.accept(events)).map(({ status }) => status))
  }
  return statuses
}

describe('reconnecting', () => {
  it('gives the same events whether the journal is read once or in parts', async () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const running = journal.turn('turn-2', { state: 'running' })
    journal.command('call-2', running, 'running')
    const before = journal.items
    const first = read(before)
    journal.command('call-2', running, 'success')
    journal.turn('turn-2', { state: 'completed', outcome: 'success' })
    const later = read(revisedSince(journal, before), {
      history: { from: 'lineage', lineage: JSON.parse(JSON.stringify(first.lineage)) }
    })
    const whole = read(journal.items)

    const [, , again] = await receive(first, later, whole)
    expect(new Set(again)).toEqual(new Set(['duplicate']))
    const byId = new Map([...first.events, ...later.events].map((event) => [event.id, event]))
    expect(graphOf([...byId.values()])).toEqual(graphOf(whole.events))
    expect(whole.gaps).toEqual([])
  })

  it('emits nothing it cannot place when nothing before the rows is known', async () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const known = read(journal.items)
    const before = journal.items
    workedTurn(journal, 'turn-2', 'call-2')
    const rows = revisedSince(journal, before)

    const blind = read(rows, { history: { from: 'unknown', agent: 'codex' } })
    expect(blind.events).toEqual([])
    expect(blind.gaps).toEqual([{ reason: 'history_unknown', count: 2 }])

    const placed = read(rows, { history: { from: 'lineage', lineage: known.lineage } })
    expect(attemptsOfTurns(placed)).toEqual([FIRST])
    expect(await receive(placed, placed)).toEqual([
      ['accepted', 'accepted', 'accepted'],
      ['duplicate', 'duplicate', 'duplicate']
    ])
  })

  it('picks up again at the first boundary the rows prove', () => {
    const journal = new FixtureJournal('codex')
    const full = [
      workedTurn(journal, 'turn-1', 'call-1'),
      journal.write(own('switch:1'), switchBody('codex', 'claude')),
      workedTurn(journal, 'turn-2', 'call-2')
    ]
    const whole = read(journal.items)
    const cut = read(
      journal.items.filter(({ itemId }) => itemId !== full[0]),
      { history: { from: 'unknown', agent: null } }
    )
    expect(attemptsOfTurns(cut)).toEqual(attemptsOfTurns(whole).slice(1))
    expect(launches(cut)).toEqual([])
    expect(cut.gaps).toContainEqual({ reason: 'parent_attempt_unknown', count: 1 })
  })

  it('places only rows it had read when later rows are lost', () => {
    const journal = new FixtureJournal('codex')
    const turn = journal.turn('turn-1', { state: 'running' })
    journal.command('call-1', turn, 'running')
    const before = journal.items
    const { lineage } = read(before)
    journal.command('call-1', turn, 'success')
    workedTurn(journal, 'turn-3', 'call-3')
    const result = read(revisedSince(journal, before), {
      history: { from: 'lineage', lineage, lost: true }
    })
    expect(toolEnds(result)).toHaveLength(1)
    expect(result.gaps).toEqual([
      { reason: 'history_lost', count: 1 },
      { reason: 'history_unknown', count: 2 }
    ])
  })

  it('refuses a lineage from another epoch', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const { lineage } = read(journal.items)
    const result = read(journal.items, {
      epoch: 'epoch-2',
      history: { from: 'lineage', lineage }
    })
    expect(result.events).toEqual([])
    expect(result.gaps).toContainEqual({ reason: 'history_replaced', count: 1 })
  })
})

describe('lineage', () => {
  it('gives each agent its own attempt and returns to the first when it is resumed', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    journal.write(own('switch:1'), switchBody('codex', 'claude'))
    workedTurn(journal, 'turn-2', 'call-2')
    journal.write(own('switch:2'), switchBody('claude', 'codex', { resumed: true }))
    workedTurn(journal, 'turn-3', 'call-3')
    const result = read(journal.items)

    const [first, second, third] = attemptsOfTurns(result)
    expect([first, third]).toEqual([FIRST, FIRST])
    expect(second).not.toBe(FIRST)
    expect(launches(result).map(({ agent, origin }) => [agent, origin.kind])).toEqual([
      ['codex', 'new'],
      ['claude', 'fork'],
      ['codex', 'resume']
    ])
    const { attempts } = graphOf(result.events)
    expect(attempts).toHaveLength(2)
    expect(attempts.find(({ attempt }) => attempt === second)?.origin).toMatchObject({
      kind: 'fork',
      parent: { attempt: FIRST }
    })
  })

  it('follows a switch row that turned out to need a fresh session', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    journal.write(own('switch:1'), switchBody('codex', 'claude'))
    const row = own('switch:2')
    journal.write(row, switchBody('claude', 'codex', { resumed: true }))
    const before = journal.items
    const { lineage } = read(before)
    journal.write(row, switchBody('claude', 'codex', { toSegmentId: 'segment-fresh' }))
    workedTurn(journal, 'turn-2', 'call-2')

    const later = read(revisedSince(journal, before), { history: { from: 'lineage', lineage } })
    expect(attemptsOfTurns(later)).toEqual(attemptsOfTurns(read(journal.items)).slice(1))
    expect(attemptsOfTurns(later)).not.toContain(FIRST)
  })

  it('forgets a switch whose row became the reason it failed', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const row = own('switch:1')
    journal.write(row, switchBody('codex', 'claude'))
    const before = journal.items
    const { lineage } = read(before)
    journal.write(row, {
      kind: 'status',
      text: "Couldn't start Claude: not signed in. The chat stays on Codex.",
      tone: 'error'
    })
    workedTurn(journal, 'turn-2', 'call-2')

    const later = read(revisedSince(journal, before), { history: { from: 'lineage', lineage } })
    const whole = read(journal.items)
    expect(attemptsOfTurns(later)).toEqual([FIRST])
    expect(whole.events).toEqual(expect.arrayContaining(later.events))
    expect(later.lineage.stretches.map(({ key }) => key)).toEqual(
      whole.lineage.stretches.map(({ key }) => key)
    )
  })

  it('places a late row where it began, not where the chat is now', () => {
    const journal = new FixtureJournal('codex')
    const turn = journal.turn('turn-1', { state: 'running' })
    journal.child('child-1', 'unverifiable', turn)
    journal.turn('turn-1', { state: 'completed', outcome: 'success' })
    journal.write(own('switch:1'), switchBody('codex', 'claude'))
    const before = journal.items
    const { lineage } = read(before)
    journal.child('child-1', 'completed', turn)
    const later = read(revisedSince(journal, before), { history: { from: 'lineage', lineage } })
    const ended = later.events.find((event) => event.type === 'child' && event.phase === 'ended')
    expect(ended).toMatchObject({ outcome: 'success', scope: { attempt: FIRST } })
  })

  it('starts a reset attempt at /clear', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    journal.write(own('clear-1'), {
      kind: 'status',
      text: 'Context cleared',
      contextClear: { operationId: 'operation-1', afterFence: 1, clearedAt: 1 }
    })
    workedTurn(journal, 'turn-2', 'call-2')
    const result = read(journal.items)
    expect(new Set(attemptsOfTurns(result)).size).toBe(2)
    expect(launches(result)[1].origin).toMatchObject({ kind: 'reset', parent: { attempt: FIRST } })
  })

  it('keeps a rewound chat’s kept work and starts another attempt for what follows', async () => {
    const journal = new FixtureJournal('codex')
    const kept = journal.turn('turn-1', { state: 'running' })
    journal.command('call-1', kept, 'success')
    journal.child('child-1', 'working', kept)
    journal.child('child-1', 'unverifiable', kept)
    journal.turn('turn-1', { state: 'completed', outcome: 'success' })
    workedTurn(journal, 'turn-2', 'call-2')
    const before = read(journal.items)

    const rewound = new FixtureJournal('codex')
    for (const { body, itemId, turnScope } of journal.items.slice(0, 3)) {
      rewound.write(own(itemId), body, { turnScope })
    }
    const replaced = rewound.items.map((item, index) => ({
      ...item,
      itemId: journal.items[index].itemId
    }))
    const rewinds = [{ id: 'epoch-2', after: replaced[2].itemId }]
    const after = read(replaced, { epoch: 'epoch-2', rewinds })
    const [, statuses] = await receive(before, after)
    expect(new Set(statuses)).toEqual(new Set(['revised', 'accepted']))
    expect(statuses.filter((status) => status === 'accepted')).toHaveLength(1)

    const next = new FixtureJournal('codex')
    workedTurn(next, 'turn-3', 'call-3')
    const verdict: AgentJournalRenderItem = {
      ...replaced[2],
      revision: 2,
      body: childBody('completed', kept)
    }
    const later = read(
      [verdict, ...next.items.map((item) => ({ ...item, sequence: item.sequence + 100 }))],
      { epoch: 'epoch-2', rewinds, history: { from: 'lineage', lineage: after.lineage } }
    )
    const reset = launches(after).find(({ origin }) => origin.kind === 'reset')
    expect(attemptsOfTurns(later)).toEqual([reset?.scope.attempt])
    expect(attemptsOfTurns(later)).not.toContain(FIRST)
    const [, , last] = await receive(before, after, later)
    expect(last).not.toContain('superseded')
    expect(last).not.toContain('rejected')
  })

  it('counts a rewind that wrote its own row once', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const row = journal.write(
      own('switch:1'),
      switchBody('codex', 'codex', { origin: 'rewind', toSegmentId: 'segment-codex' })
    )
    workedTurn(journal, 'turn-2', 'call-2')
    const result = read(journal.items, { rewinds: [{ id: 'epoch-2', after: row }] })
    expect(launches(result).map(({ origin }) => origin.kind)).toEqual(['new', 'reset'])
  })

  it('does not mistake a reused row key for an earlier rewind or attempt', () => {
    const journal = new FixtureJournal('codex')
    const kept = workedTurn(journal, 'turn-1', 'call-1')
    const reused = journal.write(
      own('switch:1'),
      switchBody('codex', 'claude', { toSegmentId: 'segment-new' })
    )
    workedTurn(journal, 'turn-2', 'call-2')
    const result = read(journal.items, {
      rewinds: [
        { id: 'epoch-2', after: reused },
        { id: 'epoch-3', after: kept }
      ]
    })
    expect(launches(result).map(({ origin }) => origin.kind)).toEqual(['new', 'reset', 'fork'])

    const discarded = new FixtureJournal('codex')
    discarded.write(own('switch:1'), switchBody('codex', 'claude', { toSegmentId: 'segment-old' }))
    workedTurn(discarded, 'turn-2', 'call-2')
    expect(attemptsOfTurns(result)).not.toContain(attemptsOfTurns(read(discarded.items))[0])
  })

  it('keeps two resumes apart when a rewind frees the row key of the first', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    journal.write(own('switch:1'), switchBody('codex', 'claude'))
    const after = workedTurn(journal, 'turn-2', 'call-2')
    journal.write(own('switch:2'), switchBody('claude', 'codex', { resumed: true }))
    const resumeOf = (result: JournalTrajectory) =>
      launches(result).find(({ origin }) => origin.kind === 'resume')?.id
    const first = resumeOf(read(journal.items))
    const second = resumeOf(read(journal.items, { rewinds: [{ id: 'epoch-2', after }] }))
    expect(second).toBeDefined()
    expect(second).not.toBe(first)
  })

  it('starts a new attempt for each rewind to the same row', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const row = own('switch:1')
    const after = journal.write(row, switchBody('codex', 'codex', { origin: 'rewind' }))
    workedTurn(journal, 'turn-2', 'call-2')
    const first = read(journal.items, { rewinds: [{ id: 'epoch-2', after }] })
    const rewinds = [
      { id: 'epoch-2', after },
      { id: 'epoch-3', after }
    ]
    const second = read(journal.items, { rewinds })
    expect(attemptsOfTurns(first)[1]).not.toBe(attemptsOfTurns(second)[1])

    const before = journal.items
    journal.write(row, switchBody('codex', 'codex', { origin: 'rewind', permission: null }))
    workedTurn(journal, 'turn-3', 'call-3')
    const later = read(revisedSince(journal, before), {
      rewinds,
      history: { from: 'lineage', lineage: second.lineage }
    })
    expect(attemptsOfTurns(later)).toEqual(attemptsOfTurns(second).slice(1))
    expect(later.lineage.stretches).toHaveLength(second.lineage.stretches.length)
  })

  it('gives restored rows back to their attempt when a rewind is undone', () => {
    const journal = new FixtureJournal('codex')
    const kept = workedTurn(journal, 'turn-1', 'call-1')
    workedTurn(journal, 'turn-2', 'call-2')
    const undone = journal.write(
      rewindUndoItemIdentity('operation-1'),
      switchBody('codex', 'codex', { origin: 'rewind' })
    )
    workedTurn(journal, 'turn-3', 'call-3')
    const rewinds = [
      { id: 'epoch-2', after: kept },
      { id: 'epoch-3', after: undone }
    ]
    const attempts = attemptsOfTurns(read(journal.items, { rewinds }))
    expect(attempts.slice(0, 2)).toEqual([FIRST, FIRST])
    expect(attempts[2]).not.toBe(FIRST)

    const again = read(journal.items, { rewinds: [...rewinds, { id: 'epoch-4', after: undone }] })
    expect(attemptsOfTurns(again).slice(0, 2)).toEqual([FIRST, FIRST])
    expect(attempts).not.toContain(attemptsOfTurns(again)[2])
  })

  it('refuses a lineage made before history was replaced in the same epoch', () => {
    const journal = new FixtureJournal('codex')
    const kept = workedTurn(journal, 'turn-1', 'call-1')
    const { lineage } = read(journal.items)
    const result = read(journal.items, {
      history: { from: 'lineage', lineage },
      rewinds: [{ id: 'rewind-1', after: kept }]
    })
    expect(result.events).toEqual([])
    expect(result.gaps).toContainEqual({ reason: 'history_replaced', count: 1 })
  })

  it('withholds a chat whose last rewind it cannot place', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const result = read(journal.items, { rewinds: [{ id: 'epoch-2', after: 'a missing row' }] })
    expect(result.events).toEqual([])
    expect(result.gaps).toEqual([
      { reason: 'rewind_boundary_unknown', count: 1 },
      { reason: 'history_unknown', count: 2 }
    ])
  })

  it('leaves a fork’s copied rows to the chat they came from', () => {
    const journal = new FixtureJournal('codex')
    journal.write(own('fork'), { kind: 'fork', fromSessionId: 'chat-parent' })
    workedTurn(journal, 'turn-1', 'call-1')
    const copiedThrough = journal.items.at(-1)?.itemId ?? null
    workedTurn(journal, 'turn-2', 'call-2')
    const parent = {
      host: 'local',
      session: 'chat-parent',
      run: 'run-1',
      attempt: firstJournalAttempt('chat-parent')
    }
    const result = read(journal.items, { fork: { parent, copiedThrough } })
    expect(toolEnds(result)).toHaveLength(1)
    expect(launches(result).map(({ origin }) => origin)).toEqual([
      { kind: 'fork', parent, at: { unknown: 'not_reported' } }
    ])
    expect(result.gaps).toEqual([{ reason: 'copied_from_parent', count: 2 }])

    const unmarked = read(journal.items)
    expect(unmarked.events).toEqual([])
    expect(unmarked.gaps).toContainEqual({ reason: 'fork_boundary_unknown', count: 1 })
  })

  it('withholds copied rows even when the fork row is missing', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const copiedThrough = journal.items.at(-1)?.itemId ?? null
    workedTurn(journal, 'turn-2', 'call-2')
    for (const history of [
      { from: 'start', agent: 'codex' },
      { from: 'unknown', agent: 'codex' }
    ] as const) {
      const result = read(journal.items, { history, fork: { parent: null, copiedThrough } })
      expect(attemptsOfTurns(result)).toEqual([FIRST])
      expect(toolEnds(result)).toHaveLength(1)
    }
  })

  it('does not take an ancestor’s fork row for the end of the copy', () => {
    const journal = new FixtureJournal('codex')
    journal.write(own('fork'), { kind: 'fork', fromSessionId: 'chat-parent' })
    workedTurn(journal, 'turn-1', 'call-1')
    journal.write(own('switch:1'), switchBody('codex', 'codex', { origin: 'fork' }))
    workedTurn(journal, 'turn-2', 'call-2')
    expect(read(journal.items).events).toEqual([])

    const copiedThrough = journal.write(
      own('switch:2'),
      switchBody('codex', 'claude', { origin: 'fork' })
    )
    workedTurn(journal, 'turn-3', 'call-3')
    const result = read(journal.items, { fork: { parent: null, copiedThrough } })
    expect(attemptsOfTurns(result)).toEqual([FIRST])
    expect(result.events[0].provenance.producer).toBe('quirky-claude-journal')
    expect(result.gaps).toContainEqual({ reason: 'fork_parent_unknown', count: 1 })
  })

  it('starts again where a rewind cut into copied rows', () => {
    const journal = new FixtureJournal('codex')
    journal.write(own('fork'), { kind: 'fork', fromSessionId: 'chat-parent' })
    workedTurn(journal, 'turn-1', 'call-1')
    const after = journal.write(own('switch:1'), switchBody('codex', 'codex', { origin: 'rewind' }))
    workedTurn(journal, 'turn-2', 'call-2')
    const result = read(journal.items, {
      fork: { parent: null, copiedThrough: 'a row the rewind removed' },
      rewinds: [{ id: 'epoch-2', after }]
    })
    expect(toolEnds(result)).toHaveLength(1)
    expect(launches(result)).toEqual([])
    expect(result.gaps).toContainEqual({ reason: 'fork_parent_unknown', count: 1 })
  })

  it('names the parent attempt a fork needs', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    journal.write(own('switch:1'), switchBody('codex', 'claude'))
    workedTurn(journal, 'turn-2', 'call-2')
    const result = read(journal.items)
    const last = journal.items.at(-1)
    expect(last && journalAttemptAt(result, last)).toBe(attemptsOfTurns(result)[1])
  })
})

function childBody(
  state: 'working' | 'completed' | 'unverifiable',
  turnItemId: string
): AgentJournalItemBody {
  const journal = new FixtureJournal('codex')
  journal.child('child-1', state, turnItemId)
  return journal.items[0].body
}

describe('child agents', () => {
  it('replaces an unproven ending with the late verdict', async () => {
    const journal = new FixtureJournal('codex')
    const turn = journal.turn('turn-1', { state: 'completed', outcome: 'success' })
    journal.child('child-1', 'unverifiable', turn)
    const early = read(journal.items)
    journal.child('child-1', 'completed', turn)
    const late = read(journal.items)
    const outcomeOf = ({ events }: JournalTrajectory) =>
      graphOf(events)
        .attempts.flatMap(({ nodes }) => nodes)
        .find(({ type }) => type === 'child')?.outcome
    expect(outcomeOf(early)).toEqual({ unknown: 'unverifiable' })
    expect(outcomeOf(late)).toBe('success')
    expect((await receive(early, late))[1]).not.toContain('accepted')
  })

  it('keeps each run of one child apart, in one attempt', () => {
    const journal = new FixtureJournal('codex')
    const turn = journal.turn('turn-1', { state: 'completed', outcome: 'success' })
    journal.child('child-1', 'completed', turn)
    const first = read(journal.items)
    journal.child('child-1', 'working', turn, { run: 'run-2' })
    const second = read(journal.items)
    const { attempts } = graphOf([...first.events, ...second.events])
    const children = attempts.flatMap(({ nodes }) => nodes.filter(({ type }) => type === 'child'))
    expect(children.map(({ outcome }) => outcome)).toEqual(
      expect.arrayContaining(['success', { unknown: 'missing_close' }])
    )
    expect(attempts).toHaveLength(2)
  })

  it('puts a child’s calls and its own children in its attempt', () => {
    const journal = new FixtureJournal('claude')
    const turn = journal.turn('turn-1', { state: 'running' })
    journal.child('child-1', 'working', turn)
    journal.tool('call-1', turn, { name: 'Read', input: {}, state: 'running' }, 'child-1')
    journal.child('child-2', 'working', turn, { parentId: 'child-1' })
    const result = read(journal.items, { history: { from: 'start', agent: 'claude' } })
    const [, child, grandchild] = launches(result).map(({ scope: { attempt } }) => attempt)
    const { attempts } = graphOf(result.events)
    const nested = attempts.find(({ attempt }) => attempt === child)
    expect(nested?.nodes.map(({ type, parent }) => [type, typeof parent])).toEqual([
      ['child', 'string'],
      ['launch', 'object'],
      ['tool', 'string']
    ])
    expect(attempts.find(({ attempt }) => attempt === grandchild)?.origin).toMatchObject({
      parent: { attempt: child }
    })
  })

  it('moves a call to the right child without counting it twice', async () => {
    const journal = new FixtureJournal('claude')
    const turn = journal.turn('turn-1', { state: 'running' })
    const call = { name: 'Read', input: {}, state: 'running' } as const
    journal.tool('call-1', turn, call, 'tool-use-id')
    const early = read(journal.items)
    journal.tool('call-1', turn, call, 'child-1')
    expect((await receive(early, read(journal.items)))[1]).toEqual(['duplicate', 'revised'])
  })
})

describe('what a row proves', () => {
  const outcomeOf = (
    agent: 'codex' | 'claude',
    call: Parameters<FixtureJournal['tool']>[2]
  ): unknown => {
    const journal = new FixtureJournal(agent)
    journal.tool('call-1', 'turn', call)
    return toolEnds(read(journal.items, { history: { from: 'start', agent } }))[0].outcome
  }

  it('does not read a cut-short, declined or status-free call as a result', () => {
    const call = { name: 'shell', input: {}, state: 'failed' } as const
    const output = { head: 'partial', byteLength: 7, digest: '0'.repeat(64), truncated: false }
    const unproven = { unknown: 'failure_unproven' }
    expect(outcomeOf('codex', { ...call, output, exitCode: -1 })).toEqual(unproven)
    expect(outcomeOf('codex', { ...call, name: 'wait_agent', output })).toEqual(unproven)
    const mcpIdentity = { server: 'docs', tool: 'search' }
    expect(outcomeOf('codex', { ...call, name: 'docs/search', mcpIdentity, output })).toBe(
      'failure'
    )
    expect(outcomeOf('claude', call)).toEqual(unproven)
    expect(outcomeOf('codex', { ...call, endedAs: 'unverifiable' })).toEqual({
      unknown: 'unverifiable'
    })
    expect(outcomeOf('codex', { ...call, name: 'web_search', state: 'completed' })).toEqual({
      unknown: 'not_reported'
    })
  })

  it('does not take what a cut-off Codex command had printed for its failure', () => {
    const command = { type: 'commandExecution', id: 'call-1', command: 'pnpm test', cwd: '/work' }
    const body = interruptedCodexItemBody(codexStreamingJournalItem(command, 'partial').body)
    const journal = new FixtureJournal('codex')
    if (body) {
      journal.write(own('codex-item:thread:call-1'), body)
    }
    expect(toolEnds(read(journal.items))).toMatchObject([
      { outcome: { unknown: 'failure_unproven' } }
    ])
  })

  it('does not take an imported call for a success', () => {
    const journal = new FixtureJournal('claude')
    journal.write(
      { provider: 'claude', sessionId: 'provider-session', uuid: 'record-1' },
      { kind: 'tool-call', name: 'Bash', input: {}, state: 'completed' }
    )
    journal.write(
      { provider: 'claude', sessionId: 'provider-session', uuid: 'record-2' },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'Running the tests' },
          { type: 'tool-call', name: 'Bash', input: {} }
        ]
      }
    )
    const result = read(journal.items)
    expect(toolEnds(result)).toMatchObject([
      { outcome: { unknown: 'imported_without_result' }, provenance: { basis: 'imported' } }
    ])
    expect(result.gaps).toEqual([{ reason: 'embedded_call', count: 1 }])
  })

  it('says so when edit tools do not tell a new file from a changed one', () => {
    const journal = new FixtureJournal('claude')
    journal.write(own('turn-changes:turn-1'), {
      kind: 'turn-changes',
      turnId: 'turn-1',
      source: 'edit-tools',
      files: [{ path: 'new.ts', status: 'modified' }]
    })
    const [, edit] = read(journal.items).events
    expect(edit).toMatchObject({ change: { unknown: 'new_or_modified' } })
  })

  it('names tools without letting text through', () => {
    const journal = new FixtureJournal('codex')
    const call = { input: {}, state: 'running' } as const
    journal.tool('mcp', 'turn', {
      ...call,
      name: 'docs/search',
      mcpIdentity: { server: 'docs', tool: 'search' }
    })
    journal.tool('path', 'turn', { ...call, name: '/Users/sam/bin/tool' })
    const names = read(journal.items).events.flatMap((event) =>
      event.type === 'tool' ? [event.name] : []
    )
    expect(names).toEqual(['mcp__docs__search', { unknown: 'unreadable_name' }])
  })

  it('leaves a turn nobody proved an unknown outcome', () => {
    const journal = new FixtureJournal('codex')
    journal.turn('no-verdict', { state: 'completed' })
    journal.turn('unproven', { state: 'unverifiable' })
    journal.turn('running', { state: 'running' })
    const outcomes = read(journal.items).events.flatMap((event) =>
      event.type === 'settlement' ? [event.outcome] : []
    )
    expect(outcomes).toEqual([{ unknown: 'no_verdict' }, { unknown: 'unverifiable' }])
  })

  it('reports one response’s input for a settled Claude turn and no more', () => {
    const journal = new FixtureJournal('claude')
    const usage = {
      inputTokens: 10,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 90,
      outputTokens: 3
    }
    const contextUsage = { used: { kind: 'estimate', usage, capturedAt: 1 } } as const
    journal.turn('running', { state: 'running', contextUsage })
    journal.turn('settled', { state: 'completed', outcome: 'success', contextUsage })
    const reported = read(journal.items).events.filter(({ type }) => type === 'usage')
    expect(reported).toMatchObject([
      {
        charge: { unknown: 'not_reported' },
        tokens: {
          input: 100,
          cacheRead: 90,
          cacheWrite: { unknown: 'zero_or_not_reported' },
          output: { unknown: 'response_unfinished' }
        }
      }
    ])
  })

  it('reads turns that older hosts kept in status rows', () => {
    const journal = new FixtureJournal('codex')
    journal.write(own('older-turn'), {
      kind: 'status',
      text: 'Codex finished',
      turnLifecycle: { turnId: 'turn-1', state: 'completed', outcome: 'success' }
    })
    expect(read(journal.items).events.at(-1)).toMatchObject({
      type: 'settlement',
      outcome: 'success'
    })
  })

  it('reports a test card, a retry notice and old child groups as gaps, never as facts', () => {
    const journal = new FixtureJournal('claude')
    const turn = journal.turn('turn-1', { state: 'running' })
    journal.write(own('test-result:call-1'), {
      kind: 'test-result',
      callId: 'call-1',
      command: 'pnpm test',
      state: 'passed',
      passed: 12
    })
    journal.write(own('claude-retry'), claudeApiRetryRowBody({ attempt: 2, max_retries: 10 }))
    journal.write(
      own('codex-retry'),
      codexProviderRetryRowBody({ error: { message: 'stream disconnected' }, willRetry: true })
    )
    journal.write(
      own('group'),
      {
        kind: 'message',
        role: 'system',
        blocks: [{ type: 'subagent-group', groupId: 'group', agents: [] }]
      },
      inTurn(turn)
    )
    const result = read(journal.items)
    expect(result.events.map(({ type }) => type)).toEqual(['launch'])
    expect(result.gaps).toEqual([
      { reason: 'provider_retry_unlinked', count: 2 },
      { reason: 'child_group', count: 1 }
    ])
  })

  it('reports compactions and answers', () => {
    const journal = new FixtureJournal('claude')
    journal.write(own('compaction'), {
      kind: 'status',
      text: 'Context compacted',
      presentation: 'compaction',
      compaction: { tokensBefore: 90_000 }
    })
    const options = [
      { id: 'allow', label: 'Allow', intent: 'allow_once' },
      { id: 'allowForSession', label: 'Allow for this session' },
      { id: 'other', label: 'Other' }
    ]
    for (const { id } of options) {
      journal.write(own(id), {
        kind: 'approval',
        title: 'Run it?',
        detail: null,
        options,
        resolution: { state: 'resolved', selectedOptionId: id, resolvedBy: 'client', resolvedAt: 1 }
      })
    }
    const result = read(journal.items)
    expect(result.events.slice(1)).toMatchObject([
      { type: 'compaction', tokensBefore: 90_000, tokensAfter: { unknown: 'not_reported' } },
      { type: 'intervention', action: 'approve', actor: { kind: 'unknown' } },
      { type: 'intervention', action: 'approve' }
    ])
    expect(result.gaps).toEqual([{ reason: 'unplaced_answer', count: 1 }])
  })
})

describe('answers to a Codex approval', () => {
  it('tells a stop, which ends the turn, from a denial', () => {
    const journal = new FixtureJournal('codex')
    const turn = journal.turn('turn-1', { state: 'running' })
    const approval = codexApprovalItem({
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: {},
      detail: null
    })
    for (const { id } of approval.options) {
      journal.write(
        own(id),
        {
          ...approval,
          resolution: {
            state: 'resolved',
            selectedOptionId: id,
            resolvedBy: 'client',
            resolvedAt: 1
          }
        },
        inTurn(turn)
      )
    }
    journal.turn('turn-1', { state: 'interrupted', outcome: 'cancellation' })
    const { events, gaps } = read(journal.items)
    const answers = events.filter((event) => event.type === 'intervention')
    expect(answers.map(({ action }) => action)).toEqual(['approve', 'approve', 'deny', 'stop'])
    const end = events.find(({ type }) => type === 'settlement')
    expect(answers.at(-1)?.scope).toEqual(end?.scope)
    expect(gaps).toEqual([])
  })
})

describe('work another stream reports', () => {
  it('leaves out covered and unsupported agents but keeps the lineage', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    journal.write(own('switch:1'), switchBody('codex', 'pi'))
    workedTurn(journal, 'turn-2', 'call-2')
    journal.write(own('switch:2'), switchBody('pi', 'claude'))
    workedTurn(journal, 'turn-3', 'call-3')

    const covered = read(journal.items, { coveredAgents: ['pi'] })
    expect(toolEnds(covered)).toHaveLength(2)
    expect(covered.gaps).toEqual([{ reason: 'covered_elsewhere', count: 2 }])
    expect(read(journal.items).gaps).toEqual([{ reason: 'unsupported_agent', count: 2 }])

    const all = read(journal.items, { coveredAgents: 'all' })
    expect(all.events).toEqual([])
    expect(all.lineage).toEqual(covered.lineage)
  })
})

describe('huge or hostile journals', () => {
  it('counts rows it cannot read and keeps the rest', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const [turn, call] = journal.items
    const result = read([
      null,
      { ...turn, body: { kind: 'turn' } },
      { ...call, itemId: 'x'.repeat(100_000) },
      { ...call, itemId: 'odd-time', observedAt: 1e300 },
      turn
    ])
    expect(result.gaps).toEqual([{ reason: 'unreadable_row', count: 3 }])
    expect(toolEnds(result)).toMatchObject([{ observedAt: { unknown: 'not_reported' } }])
    expect(attemptsOfTurns(result)).toEqual([FIRST])
  })

  it('keeps a fact whose numbers or time are out of range', () => {
    const journal = new FixtureJournal('codex')
    journal.tool('call-1', 'turn', {
      name: 'shell',
      input: {},
      state: 'completed',
      exitCode: 0,
      durationMs: 1e300
    })
    const [call] = journal.items
    const result = read([{ ...call, observedAt: 1e15 }])
    expect(toolEnds(result)).toMatchObject([
      {
        outcome: 'success',
        observedAt: { unknown: 'not_reported' },
        durationMs: { unknown: 'not_reported' }
      }
    ])
    expect(result.gaps).toEqual([])
    expect(read([{ ...call, revision: 1_000_000 }]).gaps).toEqual([
      { reason: 'unreadable_row', count: 2 }
    ])
  })

  it('opens one attempt for a row however often it was rewound to', () => {
    const journal = new FixtureJournal('codex')
    const after = workedTurn(journal, 'turn-1', 'call-1')
    const rewinds = Array.from({ length: 5_000 }, (_, index) => ({ id: `epoch-${index}`, after }))
    const { lineage } = read(journal.items, { rewinds })
    expect(lineage.stretches).toHaveLength(2)
  })

  it('does not grow its lineage each time later rows are lost', () => {
    const journal = new FixtureJournal('codex')
    workedTurn(journal, 'turn-1', 'call-1')
    const once = read([], {
      history: { from: 'lineage', lineage: read(journal.items).lineage, lost: true }
    })
    const twice = read([], { history: { from: 'lineage', lineage: once.lineage, lost: true } })
    expect(twice.lineage).toEqual(once.lineage)
  })

  it('reads a long journal in bounded parts that add up to the whole', () => {
    const journal = new FixtureJournal('codex')
    for (let index = 0; index < JOURNAL_ROW_LIMIT / 2 + 10; index += 1) {
      workedTurn(journal, `turn-${index}`, `call-${index}`)
    }
    const { items } = journal
    const first = read(items)
    expect(first.next).toBe(JOURNAL_ROW_LIMIT)
    const rest = read(items.slice(JOURNAL_ROW_LIMIT), {
      history: { from: 'lineage', lineage: first.lineage }
    })
    expect(rest.next).toBeNull()
    expect(toolEnds(first).length + toolEnds(rest).length).toBe(items.length / 2)
  })

  it('bounds attempts and files', () => {
    const journal = new FixtureJournal('codex')
    for (let index = 0; index < JOURNAL_STRETCH_LIMIT + 5; index += 1) {
      journal.write(own(`switch:${index}`), switchBody('codex', 'codex'))
    }
    workedTurn(journal, 'turn-1', 'call-1')
    const { gaps, lineage } = read(journal.items)
    expect(gaps).toEqual([
      { reason: 'stretch_limit', count: 1 },
      { reason: 'history_unknown', count: 2 }
    ])
    const again = read([], { history: { from: 'lineage', lineage } })
    expect(again.lineage.stretches).toHaveLength(lineage.stretches.length)

    const wide = new FixtureJournal('codex')
    wide.write(own('turn-changes:turn-1'), {
      kind: 'turn-changes',
      turnId: 'turn-1',
      source: 'edit-tools',
      files: Array.from({ length: JOURNAL_TURN_FILE_LIMIT + 3 }, (_, index) => ({
        path: `file-${index}`,
        status: 'modified' as const
      }))
    })
    const edited = read(wide.items)
    expect(edited.events.filter(({ type }) => type === 'edit')).toHaveLength(
      JOURNAL_TURN_FILE_LIMIT
    )
    expect(edited.gaps).toEqual([{ reason: 'file_limit', count: 3 }])
  })
})
