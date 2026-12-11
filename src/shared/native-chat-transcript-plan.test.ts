import { describe, expect, it } from 'vitest'
import {
  nativeChatLegacyTranscriptKey,
  nativeChatTranscriptKey,
  planNativeChatTranscript,
  type NativeChatTranscriptEntry,
  type NativeChatTranscriptEntryKind,
  type NativeChatTranscriptRow
} from './native-chat-transcript-plan'

const LETTERS: Record<string, NativeChatTranscriptEntryKind> = {
  p: 'prose',
  t: 'thought',
  c: 'tool',
  s: 'skill',
  q: 'question',
  k: 'card',
  n: 'notice',
  '-': 'invisible'
}

/** One letter per entry (`a` answered approval, `A` open one, `Q` open question); `|` starts the
 *  next turn and `/` switches producer within it. Keys are the entry's position. */
function entriesOf(pattern: string): NativeChatTranscriptEntry[] {
  let turn = 0
  let producer = 0
  const entries: NativeChatTranscriptEntry[] = []
  for (const char of pattern) {
    if (char === '|') {
      turn += 1
      continue
    }
    if (char === '/') {
      producer += 1
      continue
    }
    const approval = char === 'a' || char === 'A'
    const prompt = approval || char === 'q' || char === 'Q'
    entries.push({
      key: String(entries.length),
      turnKey: `t${turn}`,
      producerKey: `p${producer}`,
      kind: approval ? 'approval' : char === 'Q' ? 'question' : LETTERS[char]!,
      ...(prompt ? { answered: char === 'a' || char === 'q' } : {})
    })
  }
  return entries
}

/** Rows as a compact string: bubbles `B0`, runs `R[1,2]`, cards `C3`, notices `N4`. */
function shape(rows: readonly NativeChatTranscriptRow[]): string[] {
  return rows.map((row) => {
    switch (row.kind) {
      case 'bubble':
        return `B${row.sourceKey}`
      case 'run':
        return `R[${row.stepKeys.join(',')}]`
      case 'card':
        return `C${row.sourceKey}`
      case 'notice':
        return `N${row.sourceKey}`
      case 'stamp':
        return `S:${row.turnKey}`
    }
  })
}

const plan = (pattern: string): string[] => shape(planNativeChatTranscript(entriesOf(pattern)))

describe('planNativeChatTranscript', () => {
  it('draws each adjacent prose block as its own bubble', () => {
    expect(plan('ppp')).toEqual(['B0', 'B1', 'B2'])
  })

  it('puts one run between the bubbles a turn of mixed work leaves (SC-1)', () => {
    expect(plan('p|pcccpp')).toEqual(['B0', 'B1', 'R[2,3,4]', 'B5', 'B6'])
  })

  it('runs any nonempty stretch of thoughts, calls, skills and answered approvals', () => {
    expect(plan('t')).toEqual(['R[0]'])
    expect(plan('c')).toEqual(['R[0]'])
    expect(plan('tcsat')).toEqual(['R[0,1,2,3,4]'])
  })

  it('ends a run at an answered question, a card or a notice', () => {
    expect(plan('cqc')).toEqual(['R[0]', 'C1', 'R[2]'])
    expect(plan('ckc')).toEqual(['R[0]', 'C1', 'R[2]'])
    expect(plan('cnc')).toEqual(['R[0]', 'N1', 'R[2]'])
  })

  it('draws no open prompt in the transcript, so the run around it stays whole (SC-13, SC-14)', () => {
    expect(plan('cAc')).toEqual(['R[0,2]'])
    expect(plan('cQc')).toEqual(['R[0,2]'])
    expect(plan('pQ')).toEqual(['B0'])
  })

  it('makes an answered approval a step of its own producer, a subagent included (SC-13)', () => {
    expect(plan('cc/a|c')).toEqual(['R[0,1]', 'R[2]', 'R[3]'])
    expect(plan('cac')).toEqual(['R[0,1,2]'])
  })

  it('lets invisible entries neither join nor end a run', () => {
    expect(plan('c-t-c')).toEqual(['R[0,2,4]'])
    expect(plan('p-p')).toEqual(['B0', 'B2'])
  })

  it('never crosses a turn or a producer', () => {
    expect(plan('cc|cc')).toEqual(['R[0,1]', 'R[2,3]'])
    expect(plan('cc/cc')).toEqual(['R[0,1]', 'R[2,3]'])
    expect(plan('c|-|c')).toEqual(['R[0]', 'R[2]'])
  })

  it('keys a run by its first step', () => {
    const [run] = planNativeChatTranscript(entriesOf('-tc'))
    expect(run).toMatchObject({ kind: 'run', key: '1', stepKeys: ['1', '2'] })
  })

  it('stamps a turn before its first visible row, never on a turn with nothing drawn', () => {
    const rows = planNativeChatTranscript(entriesOf('p|--|-cp'), {
      turnStarts: [
        { turnKey: 't0', at: Date.UTC(2026, 11, 1, 15, 0) },
        { turnKey: 't1', at: Date.UTC(2026, 11, 1, 16, 0) },
        { turnKey: 't2', at: Date.UTC(2026, 11, 1, 17, 0) }
      ],
      timeZone: 'UTC'
    })
    expect(shape(rows)).toEqual(['S:t0', 'B0', 'S:t2', 'R[4]', 'B5'])
  })

  it('recomputes the first stamp when an older page is prepended', () => {
    const turnStarts = [
      { turnKey: 't0', at: Date.UTC(2026, 11, 1, 15, 31) },
      { turnKey: 't1', at: Date.UTC(2026, 11, 1, 15, 40) }
    ]
    const latestPage = planNativeChatTranscript(
      entriesOf('|p').filter((entry) => entry.turnKey === 't1'),
      { turnStarts: turnStarts.slice(1), timeZone: 'UTC' }
    )
    expect(latestPage[0]).toMatchObject({ kind: 'stamp', turnKey: 't1', showDate: true })
    const bothPages = planNativeChatTranscript(entriesOf('p|p'), { turnStarts, timeZone: 'UTC' })
    expect(shape(bothPages)).toEqual(['S:t0', 'B0', 'B1'])
  })
})

describe('transcript keys', () => {
  const at = { sessionId: 's', epoch: 3, turnKey: 'turn-u1', producerKey: 'root', itemId: 'i1' }

  it('keeps an item first block key when the item grows a second', () => {
    expect(nativeChatTranscriptKey(at)).toBe(nativeChatTranscriptKey({ ...at, part: 0 }))
    expect(nativeChatTranscriptKey({ ...at, part: 1 })).not.toBe(nativeChatTranscriptKey(at))
  })

  it('separates the same item id across producers, epochs and sessions', () => {
    const base = nativeChatTranscriptKey(at)
    expect(nativeChatTranscriptKey({ ...at, producerKey: 'agent:a' })).not.toBe(base)
    expect(nativeChatTranscriptKey({ ...at, epoch: 4 })).not.toBe(base)
    expect(nativeChatTranscriptKey({ ...at, sessionId: 't' })).not.toBe(base)
  })

  it('cannot collide by moving a separator between parts', () => {
    expect(nativeChatTranscriptKey({ ...at, turnKey: 'a|b', itemId: 'c' })).not.toBe(
      nativeChatTranscriptKey({ ...at, turnKey: 'a', itemId: 'b|c' })
    )
  })

  it('falls back to message and tool identities on legacy rows', () => {
    expect(nativeChatLegacyTranscriptKey('m1')).not.toBe(nativeChatLegacyTranscriptKey('m1', 0))
    expect(nativeChatLegacyTranscriptKey('m1', 'toolu_1')).toBe(
      nativeChatLegacyTranscriptKey('m1', 'toolu_1')
    )
  })
})

describe('run boundaries', () => {
  const at = (
    key: string,
    kind: NativeChatTranscriptEntryKind,
    observedAt: number | undefined,
    turnKey = 't0'
  ): NativeChatTranscriptEntry => ({
    key,
    turnKey,
    producerKey: 'root',
    kind,
    ...(observedAt === undefined ? {} : { observedAt })
  })
  const runs = (rows: readonly NativeChatTranscriptRow[]) =>
    rows.flatMap((row) => (row.kind === 'run' ? [row] : []))

  it('closes a run at the next visible row, not at an invisible one', () => {
    const [run] = runs(
      planNativeChatTranscript([
        at('c1', 'tool', 1_000),
        at('x', 'invisible', 2_000),
        at('c2', 'tool', 3_000),
        at('p', 'prose', 9_000)
      ])
    )
    expect(run).toMatchObject({ stepKeys: ['c1', 'c2'], boundaryAt: 9_000 })
  })

  it("closes a turn's last run at the turn's recorded completion", () => {
    const [first, second] = runs(
      planNativeChatTranscript([at('c1', 'tool', 1_000), at('c2', 'tool', 5_000, 't1')], {
        turnEndedAt: new Map([['t0', 4_000]])
      })
    )
    expect(first?.boundaryAt).toBe(4_000)
    expect(second?.boundaryAt).toBeUndefined()
  })
})
