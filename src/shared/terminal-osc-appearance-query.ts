import { findOscTerminatorStart, parseTerminalOscTerminator } from './terminal-osc-color-reply'
import {
  TERMINAL_VIEW_ANSI_COLOR_COUNT,
  type TerminalOscSpecialColorSlot
} from './terminal-view-attributes'

export type TerminalAppearanceEntry =
  | { kind: 'palette'; index: number; spec: string }
  | { kind: 'special'; slot: TerminalOscSpecialColorSlot; spec: string }

export type TerminalAppearanceQuery =
  | { kind: 'appearance'; entries: TerminalAppearanceEntry[]; endIndex: number }
  | { kind: 'partial' }
  | { kind: 'none' }

const PALETTE_PREFIX = '\x1b]4;'
const SPECIAL_PREFIXES: readonly {
  prefix: string
  slots: readonly TerminalOscSpecialColorSlot[]
}[] = [
  { prefix: '\x1b]10;', slots: ['foreground', 'background', 'cursor'] },
  { prefix: '\x1b]11;', slots: ['background', 'cursor'] },
  { prefix: '\x1b]12;', slots: ['cursor'] }
]

export const MAX_TERMINAL_APPEARANCE_OSC_CHARS = TERMINAL_VIEW_ANSI_COLOR_COUNT * 32 + 16

export const SPECIAL_COLOR_OSC: Record<TerminalOscSpecialColorSlot, number> = {
  foreground: 10,
  background: 11,
  cursor: 12
}

export function parseTerminalOscAppearanceQuery(
  data: string,
  offset: number
): TerminalAppearanceQuery {
  const special = SPECIAL_PREFIXES.find((entry) => data.startsWith(entry.prefix, offset))
  const palette = !special && data.startsWith(PALETTE_PREFIX, offset)
  if (!special && !palette) {
    if (data.length - offset < 5) {
      const fragment = data.slice(offset)
      if (
        PALETTE_PREFIX.startsWith(fragment) ||
        SPECIAL_PREFIXES.some(({ prefix }) => prefix.startsWith(fragment))
      ) {
        return { kind: 'partial' }
      }
    }
    return { kind: 'none' }
  }
  const start = offset + (special?.prefix ?? PALETTE_PREFIX).length
  const end = findOscTerminatorStart(data, start)
  if ((end === -1 ? data.length : end) - offset > MAX_TERMINAL_APPEARANCE_OSC_CHARS) {
    return { kind: 'none' }
  }
  if (end === -1) {
    return { kind: 'partial' }
  }
  const terminator = parseTerminalOscTerminator(data, end)
  if (terminator.kind !== 'complete') {
    return terminator
  }
  const body = data.slice(start, end)
  if (!body.includes('?')) {
    return { kind: 'none' }
  }
  const params = body.split(';')
  const entries: TerminalAppearanceEntry[] = []
  if (special) {
    for (let i = 0; i < special.slots.length && i < params.length; i++) {
      entries.push({ kind: 'special', slot: special.slots[i], spec: params[i] })
    }
  } else {
    for (let i = 0; i + 1 < params.length; i += 2) {
      const index = /^\d+$/u.test(params[i]) ? Number(params[i]) : -1
      if (index >= 0 && index < TERMINAL_VIEW_ANSI_COLOR_COUNT) {
        entries.push({ kind: 'palette', index, spec: params[i + 1] })
      }
    }
  }
  return entries.some(({ spec }) => spec === '?')
    ? { kind: 'appearance', entries, endIndex: terminator.endIndex }
    : { kind: 'none' }
}

export function terminalAppearanceSet(entry: TerminalAppearanceEntry): string {
  const target = entry.kind === 'palette' ? `4;${entry.index}` : SPECIAL_COLOR_OSC[entry.slot]
  return `\x1b]${target};${entry.spec}\x1b\\`
}
