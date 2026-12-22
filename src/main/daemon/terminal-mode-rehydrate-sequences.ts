import type { TerminalModes } from './types'
import { RESET_GRAPHIC_RENDITION } from '../../shared/terminal-mode-reset-profiles'

const MOUSE_TRACKING_SEQUENCES = {
  none: [],
  x10: ['\x1b[?9h'],
  vt200: ['\x1b[?1000h'],
  drag: ['\x1b[?1002h'],
  any: ['\x1b[?1003h']
} as const satisfies Record<NonNullable<TerminalModes['mouseTrackingMode']>, readonly string[]>

function activeMouseTracking(modes: TerminalModes): keyof typeof MOUSE_TRACKING_SEQUENCES {
  return modes.mouseTracking ? (modes.mouseTrackingMode ?? 'vt200') : 'none'
}

/**
 * Why: mobile alt-screen scroll gestures need xterm's mouse mode restored from cold snapshots;
 * OpenCode/OpenTUI enables scrollable panes this way. xterm tracks the protocol and the SGR
 * encoding as independent modes, so the encoding is kept even when reporting is off.
 */
export function buildMouseModeSequences(modes: TerminalModes): string[] {
  const seqs: string[] = [...MOUSE_TRACKING_SEQUENCES[activeMouseTracking(modes)]]
  if (modes.sgrMousePixelsMode) {
    seqs.push('\x1b[?1016h')
  } else if (modes.sgrMouseMode) {
    seqs.push('\x1b[?1006h')
  }
  return seqs
}

// Why no kitty flags here: renderers re-assert the snapshot's kitty flags
// (carried beside the payload) in their replay epilogue, after these screen
// switches. A re-seeded emulator uses modes.kittyKeyboardFlags directly.
export function buildRehydrateSequences(modes: TerminalModes): string {
  const seqs: string[] = []
  if (modes.alternateScreen) {
    // Why: normal-buffer serialization can leave its pen active, while the
    // separately serialized alt body assumes it starts from default SGR.
    seqs.push(`${RESET_GRAPHIC_RENDITION}\x1b[?1049h`)
  }
  if (modes.bracketedPaste) {
    seqs.push('\x1b[?2004h')
  }
  if (modes.applicationCursor) {
    seqs.push('\x1b[?1h')
  }
  // Why: a reattached pane's input mirror reads this to keep pi's modified Enter unambiguous;
  // xterm itself ignores XTMODKEYS, so older clients are unaffected.
  if (modes.modifyOtherKeys !== undefined) {
    seqs.push(`\x1b[>4;${modes.modifyOtherKeys}m`)
  }
  seqs.push(...buildMouseModeSequences(modes))
  if (activeMouseTracking(modes) !== 'none' && !modes.sgrMousePixelsMode && !modes.sgrMouseMode) {
    // Why: states the default encoding, so a replay reader never has to guess it.
    seqs.push('\x1b[?1006l')
  }
  return seqs.join('')
}
