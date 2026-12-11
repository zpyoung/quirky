import { parseTerminalOscColorQuery } from './terminal-osc-color-reply'
import { parseTerminalOscAppearanceQuery } from './terminal-osc-appearance-query'

const KITTY_QUERY = '\x1b[?u'
export const TERMINAL_COLOR_SCHEME_QUERY = '\x1b[?996n'
const OSC = '\x1b]'

/** Startup owns only the exact Kitty capability query, never mode changes or keystrokes. */
export function parsePtyStartupQuery(
  data: string,
  offset: number,
  kitty: boolean,
  appearance = false
) {
  if (kitty) {
    if (data.startsWith(KITTY_QUERY, offset)) {
      return { kind: 'kitty' as const, endIndex: offset + KITTY_QUERY.length }
    }
    if (data.length - offset < KITTY_QUERY.length && KITTY_QUERY.startsWith(data.slice(offset))) {
      return { kind: 'partial' as const }
    }
  }
  if (appearance) {
    if (data.startsWith(TERMINAL_COLOR_SCHEME_QUERY, offset)) {
      return {
        kind: 'color-scheme' as const,
        endIndex: offset + TERMINAL_COLOR_SCHEME_QUERY.length
      }
    }
    if (
      data.length - offset < TERMINAL_COLOR_SCHEME_QUERY.length &&
      TERMINAL_COLOR_SCHEME_QUERY.startsWith(data.slice(offset))
    ) {
      return { kind: 'partial' as const }
    }
    return parseTerminalOscAppearanceQuery(data, offset)
  }
  return parseTerminalOscColorQuery(data, offset)
}

/** Next offset that can start a query; once the Kitty window closes only an OSC can. */
export function nextQueryCandidate(
  data: string,
  from: number,
  kitty: boolean,
  appearance = false
): number {
  if (kitty || appearance) {
    for (
      let offset = data.indexOf('\x1b', from);
      offset !== -1;
      offset = data.indexOf('\x1b', offset + 1)
    ) {
      const next = data[offset + 1]
      if (
        next === undefined ||
        next === ']' ||
        (next === '[' && (data[offset + 2] === undefined || data[offset + 2] === '?'))
      ) {
        return offset
      }
    }
    return -1
  }
  const osc = data.indexOf(OSC, from)
  if (osc !== -1) {
    return osc
  }
  // A read can end right after the ESC that opens an OSC colour query.
  const last = data.length - 1
  return last >= from && data.charCodeAt(last) === 0x1b ? last : -1
}
