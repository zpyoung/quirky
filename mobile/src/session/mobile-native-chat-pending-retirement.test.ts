import { describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { MobileNativeChatPendingMessage } from './mobile-native-chat-pending-echo'
import {
  GLUE_SLIDE_BUDGET,
  retireLandedMobileNativeChatPending,
  selectGluedPendingIds
} from './mobile-native-chat-pending-retirement'

const NO_IMAGE_ECHOES: ReadonlySet<string> = new Set()

function turn(role: 'user' | 'assistant') {
  return (id: string, text: string, timestamp: number): NativeChatMessage => ({
    id,
    role,
    blocks: [{ type: 'text', text }],
    timestamp,
    source: 'transcript'
  })
}

const userTurn = turn('user')
const assistantTurn = turn('assistant')
const READY = assistantTurn('m1', 'ready', 1000)

/** A send captured with `tail` as the last transcript message it could see. */
function pendingSend(
  id: string,
  text: string,
  tail: string | null,
  expectedOccurrence = 1,
  baselineResolved = true
): MobileNativeChatPendingMessage {
  return { id, text, expectedOccurrence, baselineTailMessageId: tail, baselineResolved }
}

function retiredIds(
  messages: readonly NativeChatMessage[],
  pending: readonly MobileNativeChatPendingMessage[]
): string[] {
  return [...selectGluedPendingIds(messages, pending)].sort()
}

/** Sends `p1`, `p2`, … captured after the same tail. */
const after = (tail: string, ...texts: string[]) =>
  texts.map((text, index) => pendingSend(`p${index + 1}`, text, tail))

const remaining = (
  messages: readonly NativeChatMessage[],
  pending: MobileNativeChatPendingMessage[],
  imageEchoes: ReadonlySet<string> = NO_IMAGE_ECHOES
) => retireLandedMobileNativeChatPending(messages, pending, imageEchoes).map((item) => item.id)

describe('selectGluedPendingIds', () => {
  it.each([
    [
      'retires both bubbles when two rapid sends collapse into one user row',
      'run the tests again',
      ['run the tests', 'again']
    ],
    [
      'retires a glued row that concatenated with no separator at all',
      'run the testsagain',
      ['run the tests', 'again']
    ],
    ['retires three collapsed prompts in one row', 'one two three', ['one', 'two', 'three']],
    [
      'matches across tab, newline and repeated-space separators',
      'run the tests\t\n  again',
      [' run the tests\n', '\tagain ']
    ],
    [
      'matches prompts that themselves contain the separator',
      'fix the bug and run the tests',
      ['fix the bug', 'and run the tests']
    ],
    [
      'matches when one pending is a strict prefix of the next',
      'run run the tests',
      ['run', 'run the tests']
    ]
  ])('%s', (_name, row, texts) => {
    const messages = [READY, userTurn('m2', row, 5000)]
    expect(retiredIds(messages, after('m1', ...texts))).toEqual(texts.map((_, i) => `p${i + 1}`))
  })

  it('matches identical prompts sent twice and three times', () => {
    for (const ids of [
      ['p1', 'p2'],
      ['p1', 'p2', 'p3']
    ]) {
      const messages = [READY, userTurn('m2', ids.map(() => 'hi').join(' '), 5000)]
      const pending = ids.map((id, index) => pendingSend(id, 'hi', 'm1', index + 1))
      expect(retiredIds(messages, pending)).toEqual(ids)
    }
  })

  it('retires two separate glued rows against their own runs', () => {
    const messages = [READY, userTurn('m2', 'one two', 5000), userTurn('m3', 'three four', 6000)]
    const pending = [
      pendingSend('p1', 'one', 'm1'),
      pendingSend('p2', 'two', 'm1'),
      pendingSend('p3', 'three', 'm2'),
      pendingSend('p4', 'four', 'm2')
    ]
    expect(retiredIds(messages, pending)).toEqual(['p1', 'p2', 'p3', 'p4'])
  })

  // FP1: the concatenation already exists in history, older than the sends.
  it('never lets a transcript row that predates the sends retire them', () => {
    const messages = [
      userTurn('m1', 'run the tests again', 1),
      assistantTurn('m2', 'done', 2),
      assistantTurn('m3', 'anything else?', 3)
    ]
    const pending = [pendingSend('p1', 'run the tests', 'm3'), pendingSend('p2', 'again', 'm3')]
    expect(retiredIds(messages, pending)).toEqual([])
  })

  // FP2: an old turn reads like the concatenation of two much later sends.
  it('never lets an older turn retire sends captured after it', () => {
    const messages = [userTurn('m1', 'fix the bug', 1000), assistantTurn('m2', 'fixed', 1100)]
    const pending = [pendingSend('p1', 'fix the', 'm2'), pendingSend('p2', 'bug', 'm2')]
    expect(retiredIds(messages, pending)).toEqual([])
  })

  it.each([
    ['rejects a row the pending run only prefixes', 'run the tests again with coverage'],
    // A lone exact match is an ordinary landing, not glue.
    ['rejects a run that only partly spells the row', 'run the tests']
  ])('%s', (_name, row) => {
    const messages = [READY, userTurn('m2', row, 5000)]
    expect(retiredIds(messages, after('m1', 'run the tests', 'again'))).toEqual([])
  })

  it('rejects glue when a send in the run cannot resolve its own tail', () => {
    const messages = [READY, userTurn('m2', 'one two', 5000)]
    const pending = [pendingSend('p1', 'one', 'm1'), pendingSend('p2', 'two', 'paginated-away')]
    expect(retiredIds(messages, pending)).toEqual([])
  })

  it('treats a null tail as "transcript was empty", so any row can glue', () => {
    const messages = [userTurn('m1', 'one two', 5000)]
    const pending = [pendingSend('p1', 'one', null), pendingSend('p2', 'two', null)]
    expect(retiredIds(messages, pending)).toEqual(['p1', 'p2'])
  })

  // Unresolved baselines are held out of matching until the drafts hook rebases
  // them onto the first authoritative read — see mobile-native-chat-pending-baseline.
  it('holds out sends whose baseline has not been rebased onto a real transcript', () => {
    const messages = [userTurn('m1', 'one two', 1000)]
    const pending = [
      pendingSend('p1', 'one', null, 1, false),
      pendingSend('p2', 'two', null, 1, false)
    ]
    expect(retiredIds(messages, pending)).toEqual([])
  })

  // A head that can never match must not freeze the run behind it: one stuck
  // bubble would otherwise disable glue retirement for the rest of the session.
  it('glues a later pair even when the head of the run can never match', () => {
    const messages = [
      userTurn('m0', 'unrelated', 1000),
      userTurn('m1', 'fix the bug', 5000),
      userTurn('m2', 'ship the fix', 6000)
    ]
    const stuckHead = pendingSend('p0', 'bug', 'm0')
    const pair = [pendingSend('p1', 'ship the', 'm0'), pendingSend('p2', 'fix', 'm0')]
    expect(retiredIds(messages, [stuckHead, ...pair])).toEqual(['p1', 'p2'])
  })

  // Nothing bounds how many sends pile onto the agent's input line, so the
  // slide's budget must never truncate a genuine glue.
  it('retires a glued run far longer than the slide budget', () => {
    const words = Array.from({ length: 12 }, (_, index) => `w${index}`)
    const messages = [assistantTurn('m1', 'ready', 1000), userTurn('m2', words.join(' '), 5000)]
    const pending = words.map((word, index) => pendingSend(`p${index}`, word, 'm1'))
    expect(retiredIds(messages, pending)).toHaveLength(words.length)
  })

  it('skips a caption-less image echo instead of gluing it', () => {
    const messages = [READY, userTurn('m2', 'one two', 5000)]
    expect(retiredIds(messages, after('m1', '', 'one', 'two'))).toEqual(['p2', 'p3'])
  })

  it('keeps a captioned image echo and its neighbors until the preview is rebound', () => {
    const messages = [READY, userTurn('m2', 'one two', 5000)]
    const pending = [
      { ...pendingSend('p1', 'one', 'm1'), images: ['file:///a.png'] },
      pendingSend('p2', 'two', 'm1')
    ]
    expect(retiredIds(messages, pending)).toEqual([])
    expect(remaining(messages, pending)).toEqual(['p1', 'p2'])
  })

  it('retires an image send glued with the text send beside it once its preview rebinds', () => {
    // An image echo left out of the glue pass would act as a barrier and strand both sends.
    const messages = [READY, userTurn('m2', 'one two', 5000)]
    const pending = [
      { ...pendingSend('p1', 'one', 'm1'), images: ['file:///a.png'] },
      pendingSend('p2', 'two', 'm1')
    ]
    const rebound: ReadonlySet<string> = new Set(['p1'])
    expect([...selectGluedPendingIds(messages, pending, new Set(), rebound)].sort()).toEqual([
      'p1',
      'p2'
    ])
    expect(remaining(messages, pending, rebound)).toEqual([])
  })

  it('still strands nothing when the glued row belongs to an older baseline', () => {
    // The per-send boundary still applies to a rebound image echo.
    const messages = [userTurn('m1', 'one two', 1000), assistantTurn('m2', 'ready', 5000)]
    const pending = [
      { ...pendingSend('p1', 'one', 'm2'), images: ['file:///a.png'] },
      pendingSend('p2', 'two', 'm2')
    ]
    expect([...selectGluedPendingIds(messages, pending, new Set(), new Set(['p1']))]).toEqual([])
  })

  it('does nothing for a single pending send', () => {
    const messages = [READY, userTurn('m2', 'one two', 5000)]
    expect(retiredIds(messages, after('m1', 'one'))).toEqual([])
  })

  // The cursor slides past a head that cannot match, so a turn may try several
  // start positions — but one inspection budget covers the whole slide, keeping
  // the work linear in the run length rather than quadratic. The attempt already
  // in flight is allowed to overshoot the remaining budget, deliberately: that is
  // what guarantees a genuine long glue is never truncated.
  it('keeps segment inspection linear in the run length per transcript turn', () => {
    const pendingCount = 96
    const turnCount = 12
    const text = `${'a '.repeat(pendingCount)}x`
    const messages = [
      assistantTurn('tail', 'ready', 1000),
      ...Array.from({ length: turnCount }, (_, index) => userTurn(`m${index}`, text, 2000 + index))
    ]
    const pending = Array.from({ length: pendingCount }, (_, index) =>
      pendingSend(`p${index}`, 'a', 'tail', index + 1)
    )
    const startsWith = vi.spyOn(String.prototype, 'startsWith')
    let segmentChecks = 0
    try {
      expect(retiredIds(messages, pending)).toEqual([])
      segmentChecks = startsWith.mock.calls.length
    } finally {
      startsWith.mockRestore()
    }
    expect(segmentChecks).toBeLessThanOrEqual(turnCount * (2 * pendingCount + GLUE_SLIDE_BUDGET))
  })
})

describe('retireLandedMobileNativeChatPending', () => {
  it('retires exact landings by ordinal and glued rows in the same pass', () => {
    const messages = [
      READY,
      userTurn('m2', 'standalone', 4000),
      userTurn('m3', 'run the tests again', 5000)
    ]
    const pending = [
      pendingSend('p0', 'standalone', 'm1'),
      pendingSend('p1', 'run the tests', 'm2'),
      pendingSend('p2', 'again', 'm2')
    ]
    expect(remaining(messages, pending)).toEqual([])
  })

  // The drafts effect early-outs on `next === current`; a fresh array would re-enter it every frame.
  it('returns the input array itself when nothing retires', () => {
    const pending = after('m1', 'one', 'two')
    expect(retireLandedMobileNativeChatPending([READY], pending, NO_IMAGE_ECHOES)).toBe(pending)
  })

  it('keeps sends whose glue candidate predates them', () => {
    const messages = [userTurn('m1', 'fix the bug', 1000), assistantTurn('m2', 'fixed', 1100)]
    expect(remaining(messages, after('m2', 'fix the', 'bug'))).toEqual(['p1', 'p2'])
  })

  it('does not glue former neighbors across an exact-landed send', () => {
    const messages = [
      assistantTurn('m0', 'ready', 1000),
      userTurn('m1', 'middle', 2000),
      userTurn('m2', 'one two', 3000)
    ]
    expect(remaining(messages, after('m0', 'one', 'middle', 'two'))).toEqual(['p1', 'p3'])
  })

  it('keeps image echoes until their preview is rebound', () => {
    const pending = [{ ...pendingSend('p1', 'photo', 'm1'), images: ['file:///a.png'] }]
    expect(remaining([READY], pending)).toEqual(['p1'])
    expect(retireLandedMobileNativeChatPending([READY], pending, new Set(['p1']))).toEqual([])
  })
})

describe('retireLandedMobileNativeChatPending on a PTY-typed send', () => {
  // A TUI may record the leading Ctrl+U transport byte as prompt content.
  const COMPOSER_TEXT = 'run the focused tests\nand summarize failures'
  const TRANSCRIPT_ROW = `\u0015${COMPOSER_TEXT}`

  it('retires the echo of a row the TUI pasted the Ctrl+U byte into', () => {
    const messages = [
      assistantTurn('m1', 'ready', 1000),
      userTurn('m2', TRANSCRIPT_ROW, 5000),
      assistantTurn('m3', 'on it', 6000)
    ]
    const pending = [pendingSend('p1', COMPOSER_TEXT, 'm1')]

    expect(retireLandedMobileNativeChatPending(messages, pending, NO_IMAGE_ECHOES)).toEqual([])
  })

  it('still holds the echo when no row carries the text at all', () => {
    const messages = [assistantTurn('m1', 'ready', 1000)]
    const pending = [pendingSend('p1', COMPOSER_TEXT, 'm1')]

    expect(retireLandedMobileNativeChatPending(messages, pending, NO_IMAGE_ECHOES)).toEqual(pending)
  })
})
