import { describe, expect, it } from 'vitest'
import {
  buildTerminalLiveMirrorPayload,
  computeTerminalLiveMirrorStep,
  type TerminalLiveMirrorStep
} from './terminal-live-preedit-mirror'

type MirrorFrame = { readonly text: string; readonly composing?: boolean }

function runMirrorSequence(
  fieldStates: readonly (string | MirrorFrame)[],
  { commitAtEnd = false }: { readonly commitAtEnd?: boolean } = {}
) {
  const payloads: string[] = []
  let sentText = ''
  let heldText = ''
  const apply = (step: TerminalLiveMirrorStep) => {
    const payload = buildTerminalLiveMirrorPayload(step)
    if (payload.length > 0) {
      payloads.push(payload)
    }
    sentText = step.nextSentText
    heldText = step.heldText
  }
  for (const frame of fieldStates) {
    const { text, composing } = typeof frame === 'string' ? { text: frame } : frame
    apply(computeTerminalLiveMirrorStep(sentText, text, { commitHeld: false, composing }))
  }
  if (commitAtEnd) {
    apply(computeTerminalLiveMirrorStep(sentText, sentText + heldText, { commitHeld: true }))
  }
  return { payloads, sentText, heldText }
}

/** Frames the IME marks as preedit, followed by the committed text. */
const composed = (preedit: string[], committed: string): MirrorFrame[] => [
  ...preedit.map((text) => ({ text, composing: true })),
  { text: committed, composing: false }
]

const held = (sentText: string, field: string) =>
  computeTerminalLiveMirrorStep(sentText, field, { commitHeld: false })

describe('terminal live preedit mirror with a reported marked-text range', () => {
  it.each([
    {
      name: 'Japanese romaji, with no reading on the PTY and no DEL to repair it',
      frames: composed(['s', 'さ', 'さく', 'さくら'], '桜'),
      sent: '桜'
    },
    {
      name: 'ASCII pinyin preedit, which no code-point rule could keep back',
      frames: composed(['n', 'ni', 'niha', 'nihao'], '你好'),
      sent: '你好'
    },
    {
      name: 'Hangul, landing the syllable once with no DEL correction',
      frames: composed(['ㅎ', '하', '한'], '한'),
      sent: '한'
    }
  ])('sends only the commit of $name', ({ frames, sent }) => {
    expect(runMirrorSequence(frames, { commitAtEnd: true })).toEqual({
      payloads: [sent],
      sentText: sent,
      heldText: ''
    })
  })

  it('Given ASCII typing When the range is reported empty Then every character mirrors immediately', () => {
    const run = runMirrorSequence(['a', 'ab', 'abc'].map((text) => ({ text, composing: false })))

    expect(run.payloads).toEqual(['a', 'b', 'c'])
    expect(run.heldText).toBe('')
  })

  it('Given committed text When a new composition starts Then the commit stays and only the preedit is held', () => {
    const committed = computeTerminalLiveMirrorStep('', 'ls ', {
      commitHeld: false,
      composing: false
    })
    expect(committed.nextSentText).toBe('ls ')

    const step = computeTerminalLiveMirrorStep('ls ', 'ls さ', {
      commitHeld: false,
      composing: true
    })

    expect(buildTerminalLiveMirrorPayload(step)).toBe('')
    expect(step.nextSentText).toBe('ls ')
    expect(step.heldText).toBe('さ')
  })

  it('Given a composition that rewrites already-sent text When the step runs Then DEL erases only the difference', () => {
    const step = computeTerminalLiveMirrorStep('abc', 'abX', { commitHeld: false, composing: true })

    expect(buildTerminalLiveMirrorPayload(step)).toBe('\x7f')
    expect(step.nextSentText).toBe('ab')
    expect(step.heldText).toBe('X')
  })
})

describe('terminal live preedit mirror with no marked-text report', () => {
  it.each([
    {
      // The ASCII part still leaks and is DEL-repaired, but no partial kana reaches the PTY.
      name: 'Japanese romaji, holding the whole multi-code-point reading as one unit',
      fields: ['k', 'ky', 'きょ', 'きょう'],
      payloads: ['k', 'y', '\x7f\x7f', 'きょう'],
      sent: 'きょう'
    },
    {
      name: 'Hangul with no jamo leaking',
      fields: ['ㅎ', '하', '한'],
      payloads: ['한'],
      sent: '한'
    },
    {
      name: 'multi-syllable Hangul, held until commit',
      fields: ['ㅎ', '하', '한', '한ㄱ', '한그', '한글'],
      payloads: ['한글'],
      sent: '한글'
    },
    {
      name: 'dubeolsik resplit 간→가나 with no intermediate syllable',
      fields: ['ㄱ', '가', '간', '가나'],
      payloads: ['가나'],
      sent: '가나'
    }
  ])('mirrors $name', ({ fields, payloads, sent }) => {
    const run = runMirrorSequence(fields, { commitAtEnd: true })

    expect(run.payloads).toEqual(payloads)
    expect(run.sentText).toBe(sent)
    expect(run.heldText).toBe('')
  })

  it('Given a timer-committed hold When composition continues Then DEL corrections repair the premature commit', () => {
    const commit = computeTerminalLiveMirrorStep('', '하', { commitHeld: true })
    expect(buildTerminalLiveMirrorPayload(commit)).toBe('하')

    const correction = held(commit.nextSentText, '한')

    expect(buildTerminalLiveMirrorPayload(correction)).toBe('\x7f')
    expect(correction.nextSentText).toBe('')
    expect(correction.heldText).toBe('한')
  })

  it('Given pure ASCII typing When nothing is reported Then mirroring stays immediate with no held text', () => {
    const run = runMirrorSequence(['a', 'ab', 'abc'])

    expect(run.payloads).toEqual(['a', 'b', 'c'])
    expect(run.heldText).toBe('')
  })

  it('Given a trailing space after held text When the step runs Then the space commits the hold', () => {
    const beforeSpace = runMirrorSequence(['ㅎ', '하', '한'])
    expect(beforeSpace.heldText).toBe('한')

    const step = held(beforeSpace.sentText, '한 ')

    expect(buildTerminalLiveMirrorPayload(step)).toBe('한 ')
    expect(step.heldText).toBe('')
  })

  it('Given a trailing ASCII letter after held text When the step runs Then the hold commits with the letter', () => {
    const before = held('', '한')
    expect(before.heldText).toBe('한')

    const step = held(before.nextSentText, '한a')

    expect(buildTerminalLiveMirrorPayload(step)).toBe('한a')
    expect(step.heldText).toBe('')
  })

  it('Given Vietnamese telex whose commit ends in ASCII When the step runs Then it mirrors immediately', () => {
    const step = held('', 'tiếng')

    expect(buildTerminalLiveMirrorPayload(step)).toBe('tiếng')
    expect(step.heldText).toBe('')
  })

  it('Given sent text When the user deletes everything Then erases with one DEL per code point', () => {
    const step = held('한글a', '')

    expect(step).toEqual({ eraseCount: 3, appendText: '', nextSentText: '', heldText: '' })
    expect(buildTerminalLiveMirrorPayload(step)).toBe('\x7f\x7f\x7f')
  })

  // The fallback has no composing signal, so after a settle commit it must not reach back and
  // re-hold delivered text for the caller to erase with DEL.
  it('Given a non-composing script on the fallback path When the settle timer commits between keystrokes Then nothing already sent is erased', () => {
    const word = Array.from('приветмир')
    const fields = word.map((_, index) => word.slice(0, index + 1).join(''))
    let sentText = ''
    const payloads: string[] = []

    // Every keystroke is followed by a settle commit, the Android shape.
    for (const field of fields) {
      const live = held(sentText, field)
      const settled = computeTerminalLiveMirrorStep(live.nextSentText, field, { commitHeld: true })
      payloads.push(...[live, settled].map(buildTerminalLiveMirrorPayload))
      sentText = settled.nextSentText
    }

    const wire = payloads.join('')
    expect(wire, 'a DEL erases a character the pty already received').not.toContain('\x7f')
    expect(wire).toBe(word.join(''))
  })

  it('Given empty field and empty sent text When committing Then produces a zero step', () => {
    const step = computeTerminalLiveMirrorStep('', '', { commitHeld: true })

    expect(buildTerminalLiveMirrorPayload(step)).toBe('')
    expect(step).toEqual({ eraseCount: 0, appendText: '', nextSentText: '', heldText: '' })
  })
})

// Captured iPhone input events; preserve intermediate deletions and repeated values.
// prettier-ignore
const cheonjiinFields = [
  'ㅇ', '', '이', '', '아', '', '안', '안ㄴ', '안ㄴㆍ', '안ㄴ',
  '안ㄴᆢ', '안ㄴ', '안', '안녀', '안', '안녕', '안녕ㅅ', '안녕', '안녕ㅎ', '안녕',
  '안녕히', '안녕', '안녕하', '안녕', '안녕핫', '안녕', '안녕하ᄉᆞ', '안녕하', '안녕하서', '안녕하',
  '안녕하세', '안녕하', '안녕하셍', '안녕하', '안녕하세ᄋᆞ', '안녕하세', '안녕하세ᄋᆢ', '안녕하세', '안녕하세요'
] as const
// prettier-ignore
const twoSetFields = [
  'ㅇ', '', '아', '', '안', '안ㄴ', '안', '안녀', '안', '안녕',
  '안녕ㅎ', '안녕', '안녕하', '안녕', '안녕핫', '안녕핫ㅇ', '안녕핫', '안녕', '안녕하', '안녕',
  '안녕핫', '안녕', '안녕하세', '안녕하', '안녕하셍', '안녕하', '안녕하세요'
] as const

describe('terminal live mirror with iOS keyboard edits', () => {
  it.each([
    { keyboard: 'Cheonjiin', fields: cheonjiinFields },
    { keyboard: 'two-set', fields: twoSetFields },
    {
      keyboard: 'autocorrect around a held Korean tail',
      fields: ['teh 하', 'teh 하ᄉᆞ', 'the 하ᄉᆞ', 'the 하세 ']
    },
    {
      keyboard: 'replacement of an already-sent Korean prefix',
      fields: ['안녕하', '안녕하ᄉᆞ', '반가ᄉᆞ', '반가워 ']
    },
    {
      keyboard: 'delete-all with a held Korean tail',
      fields: ['안녕하', '안녕하ᄉᆞ', '', '새 입력 ']
    }
  ])('replays $keyboard edits for both receiver deletion units', ({ fields }) => {
    const run = runMirrorSequence(fields.map((text) => ({ text, composing: false })))
    const segmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' })
    for (const receiver of ['code-point', 'grapheme']) {
      let received = ''
      for (const character of run.payloads.join('')) {
        if (character === '\x7f') {
          const units =
            receiver === 'code-point'
              ? Array.from(received)
              : Array.from(segmenter.segment(received), ({ segment }) => segment)
          received = units.slice(0, -1).join('')
        } else {
          received += character
        }
      }
      expect(received, receiver).toBe(fields.at(-1))
    }
    expect(run.sentText).toBe(fields.at(-1))
    expect(run.heldText).toBe('')
  })

  it.each([
    ['안녕', '안녕하ᄉᆞ', false, '하', 'ᄉᆞ'],
    ['안녕하', '안녕하서', false, '서', ''],
    ['하', '하ᆞ', false, '', 'ᆞ'],
    ['안녕하', '안녕하ᄉᆞ ', false, 'ᄉᆞ ', ''],
    ['안녕하', '안녕하ᄉᆞ', true, 'ᄉᆞ', ''],
    ['', 'abc', false, 'abc', ''],
    ['', 'ㅅ', false, 'ㅅ', ''],
    ['', 'ㆍ', false, 'ㆍ', ''],
    ['', '안', false, '안', ''],
    ['', '😀', false, '😀', '']
  ] as const)(
    'holds only the unsent jamo tail: %s → %s (commit=%s)',
    (sent, field, commitHeld, appendText, heldText) => {
      expect(computeTerminalLiveMirrorStep(sent, field, { commitHeld, composing: false })).toEqual({
        eraseCount: 0,
        appendText,
        nextSentText: sent + appendText,
        heldText
      })
    }
  )
})
