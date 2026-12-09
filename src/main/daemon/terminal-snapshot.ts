import type { TerminalOscLinkRange } from '../../shared/terminal-osc-link-ranges'
import type { TerminalModes } from './terminal-modes'
import type { TerminalOwner } from '../../shared/terminal-owner'
import type { RuntimeTerminalProjection } from '../../shared/runtime-terminal-contracts'

export type TerminalSnapshotReadOptions = {
  scrollbackRows?: number
  /** Return the screen's rows instead of ANSI; only sent to daemons that advertised support. */
  visibleProjection?: true
}

export type TerminalSnapshot = {
  snapshotAnsi: string
  /** Parser tail is already counted by the snapshot sequence and must restore last. */
  pendingEscapeTailAnsi?: string
  /** Normal buffer captured separately while snapshotAnsi holds an alternate buffer. */
  scrollbackAnsi: string
  oscLinks?: TerminalOscLinkRange[]
  rehydrateSequences: string
  /** Live modes and cursor state that can be restored without the alt frame. */
  frameRestoreAnsi?: string
  cwd: string | null
  modes: TerminalModes
  cols: number
  rows: number
  scrollbackLines: number
  lastTitle?: string
  /** Optional because persisted snapshots and older v19 daemons lack it. */
  outputSequence?: number
  /** Ordered shell lifecycle evidence captured at this snapshot boundary. */
  terminalOwner?: TerminalOwner
  /** Cursor move applied between the cold seed and the live process’s first output. */
  historySeedShellPosition?: string
}

export type TerminalVisibleProjectionSnapshot = Pick<
  TerminalSnapshot,
  'cols' | 'rows' | 'cwd' | 'modes' | 'lastTitle' | 'terminalOwner'
> & {
  visibleProjection: RuntimeTerminalProjection
  outputSequence: number
}
