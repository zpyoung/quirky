import type { Terminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import {
  buildAbsoluteCursorRestoreSequence,
  readSavedCursorRegister,
  serializeCurrentPenState
} from '../../shared/terminal-serialize-absolute-cursor'
import type { SavedCursorRegister } from '../../shared/terminal-serialize-absolute-cursor'
import type { TerminalModes } from './types'
import { buildMouseModeSequences } from './terminal-mode-rehydrate-sequences'

export function buildFrameRestoreSnapshotFields(
  serializer: SerializeAddon,
  terminal: Terminal,
  modes: TerminalModes
): { frameRestoreAnsi?: string } {
  return modes.alternateScreen
    ? {
        frameRestoreAnsi: buildTerminalFrameRestoreSequences(
          serializer,
          terminal,
          modes,
          readSavedCursorRegister(terminal)
        )
      }
    : {}
}

/** Restores live terminal state without replaying an alternate-screen frame. */
function buildTerminalFrameRestoreSequences(
  serializer: SerializeAddon,
  terminal: Terminal,
  modes: TerminalModes,
  savedCursor: SavedCursorRegister | null
): string {
  const terminalModes = terminal.modes
  const seqs: string[] = ['\x1b[0m\x1b[?1049h', serializeCurrentPenState(serializer, terminal)]
  if (terminalModes.applicationCursorKeysMode) {
    seqs.push('\x1b[?1h')
  }
  if (terminalModes.applicationKeypadMode) {
    seqs.push('\x1b[?66h')
  }
  if (terminalModes.bracketedPasteMode) {
    seqs.push('\x1b[?2004h')
  }
  if (terminalModes.insertMode) {
    seqs.push('\x1b[4h')
  }
  if (terminalModes.reverseWraparoundMode) {
    seqs.push('\x1b[?45h')
  }
  if (terminalModes.sendFocusMode) {
    seqs.push('\x1b[?1004h')
  }
  if (!terminalModes.wraparoundMode) {
    seqs.push('\x1b[?7l')
  }
  seqs.push(...buildMouseModeSequences(modes))
  if (!terminalModes.showCursor) {
    seqs.push('\x1b[?25l')
  }
  seqs.push(
    buildAbsoluteCursorRestoreSequence(terminal, savedCursor, {
      restoreModesWithoutCursor: true
    })
  )
  return seqs.join('')
}
