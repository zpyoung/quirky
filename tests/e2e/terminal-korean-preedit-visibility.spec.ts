/**
 * Headless end-to-end coverage for 2-Set Korean terminal input, asserting what the user sees.
 *
 * Two IME defects shipped past a suite of ~3000 passing IME assertions. Both were invisible to it
 * for the same reason: every assertion was about bytes reaching the PTY, and a preedit rendered
 * into a hidden overlay satisfies all of them while the user composes blind. The real-geometry
 * coverage that would have caught it existed, but was `@headful`, env-gated and macOS-only, so it
 * never ran in CI.
 *
 * This file closes that gap. Composition is driven through CDP `Input.imeSetComposition`, which
 * opens a genuine Chromium composition session with no native IME, no accessibility grant and no
 * system input source — so the geometry assertions run in the normal headless CI project.
 */
import { expect, test } from './helpers/quirky-app'
import { closeTerminalImePaneArena, openTerminalImePaneArena } from './terminal-ime-pane-arena'
import {
  commitImeText,
  composeHangulSyllable,
  dispatchPlainEnter,
  dispatchResumedCompositionUpdate,
  type ImeKeyIdentity
} from './terminal-ime-cdp-composition'
import { readTerminalImeBoundaryTrace } from './terminal-ime-boundary-probe'
import {
  createTerminalImeByteReader,
  removeTerminalImeByteReader,
  startTerminalImeByteReader,
  waitForTerminalImeBytes
} from './terminal-ime-byte-reader'
import {
  expectPreeditHidden,
  expectPreeditRendered,
  samplePreeditOverlay
} from './terminal-ime-preedit-overlay-probe'

/** 2-Set Korean maps each jamo to a QWERTY position; the IME rewrites `key` to the jamo itself. */
const JAMO: Record<string, ImeKeyIdentity> = {
  ㅎ: { key: 'ㅎ', code: 'KeyG', keyCode: 71 },
  ㅏ: { key: 'ㅏ', code: 'KeyK', keyCode: 75 },
  ㄴ: { key: 'ㄴ', code: 'KeyS', keyCode: 83 },
  ㄱ: { key: 'ㄱ', code: 'KeyR', keyCode: 82 },
  ㅡ: { key: 'ㅡ', code: 'KeyM', keyCode: 77 },
  ㄹ: { key: 'ㄹ', code: 'KeyF', keyCode: 70 }
}

/** ㅎ → ㅏ → ㄴ assembles 한; the preedit shows the partially assembled syllable at each step. */
const HAN_FRAMES = [
  { jamoKey: JAMO['ㅎ'], preedit: 'ㅎ' },
  { jamoKey: JAMO['ㅏ'], preedit: '하' },
  { jamoKey: JAMO['ㄴ'], preedit: '한' }
] as const

/** ㄱ → ㅡ → ㄹ assembles 글. */
const GEUL_FRAMES = [
  { jamoKey: JAMO['ㄱ'], preedit: 'ㄱ' },
  { jamoKey: JAMO['ㅡ'], preedit: '그' },
  { jamoKey: JAMO['ㄹ'], preedit: '글' }
] as const

test.describe('Terminal 2-Set Korean preedit visibility', () => {
  test('shows every assembling jamo at non-zero size and commits the syllable ahead of the newline', async ({
    quirkyPage,
    testRepoPath
  }, testInfo) => {
    const arena = await openTerminalImePaneArena(quirkyPage)
    const reader = createTerminalImeByteReader(testRepoPath, 1)
    let completed = false
    try {
      await startTerminalImeByteReader(quirkyPage, arena.ptyId, reader)
      await expectPreeditHidden(quirkyPage, 'before composing')

      for (const frame of HAN_FRAMES) {
        await composeHangulSyllable(arena.session, quirkyPage, [frame])
        await expectPreeditRendered(quirkyPage, frame.preedit, `composing ${frame.preedit}`)
      }

      await commitImeText(arena.session, '한')
      await expectPreeditHidden(quirkyPage, 'after committing 한')

      await dispatchPlainEnter(arena.session)

      const received = await waitForTerminalImeBytes(quirkyPage, reader)
      expect(received).toEqual([Buffer.from('한\n').toString('hex')])

      const trace = await readTerminalImeBoundaryTrace(quirkyPage)
      // The ordering the user reported as broken: the syllable must precede the newline.
      expect(trace.onData.join('')).toBe('한\r')
      completed = true
    } finally {
      await closeTerminalImePaneArena(arena, testInfo, 'korean-preedit-visibility', !completed)
      removeTerminalImeByteReader(reader)
    }
  })

  test('keeps a preedit the IME resumes without a compositionstart visible', async ({
    quirkyPage
  }, testInfo) => {
    // Red on `main`, by design. xterm adds `.active` to the overlay only in its `compositionstart`
    // handler, so a preedit resumed by a bare `compositionupdate` is written into a hidden element
    // and the user composes blind while the committed bytes still land correctly — which is why no
    // byte-level assertion ever saw it. Pre-existing and broken in every shipped build; closed by
    // the visibility fix in xterm's own composition helper one layer below this one.
    const arena = await openTerminalImePaneArena(quirkyPage)
    let completed = false
    try {
      // Synthesised, not replayed — see dispatchResumedCompositionUpdate for why the recorded
      // corpus cannot supply this ordering and why it is still reachable in production.
      await dispatchResumedCompositionUpdate(quirkyPage, '한')

      const sample = await samplePreeditOverlay(quirkyPage)
      expect(sample.found, 'no composition overlay exists').toBe(true)
      expect(sample.text, 'the resumed preedit text never reached the overlay').toBe('한')
      expect(
        sample.rect.width,
        'the resumed preedit was written into an overlay with zero width — the user composes blind'
      ).toBeGreaterThan(0)
      expect(sample.rect.height, 'the resumed preedit overlay has zero height').toBeGreaterThan(0)
      completed = true
    } finally {
      await closeTerminalImePaneArena(arena, testInfo, 'korean-resumed-preedit', !completed)
    }
  })

  test('loses and duplicates nothing when back-to-back syllables commit at full speed', async ({
    quirkyPage,
    testRepoPath
  }, testInfo) => {
    const arena = await openTerminalImePaneArena(quirkyPage)
    const reader = createTerminalImeByteReader(testRepoPath, 1)
    let completed = false
    try {
      await startTerminalImeByteReader(quirkyPage, arena.ptyId, reader)
      // No settle time between frames or between syllables: the cadence a fast typist produces,
      // and the one that used to drop or double a syllable at the boundary.
      for (let repetition = 0; repetition < 4; repetition += 1) {
        await composeHangulSyllable(arena.session, quirkyPage, HAN_FRAMES, 0)
        await commitImeText(arena.session, '한')
        await composeHangulSyllable(arena.session, quirkyPage, GEUL_FRAMES, 0)
        await commitImeText(arena.session, '글')
      }
      await dispatchPlainEnter(arena.session)

      const received = await waitForTerminalImeBytes(quirkyPage, reader)
      expect(received).toEqual([Buffer.from(`${'한글'.repeat(4)}\n`).toString('hex')])

      const trace = await readTerminalImeBoundaryTrace(quirkyPage)
      expect(trace.onData.join('')).toBe(`${'한글'.repeat(4)}\r`)
      completed = true
    } finally {
      await closeTerminalImePaneArena(arena, testInfo, 'korean-fast-cadence', !completed)
      removeTerminalImeByteReader(reader)
    }
  })
})
