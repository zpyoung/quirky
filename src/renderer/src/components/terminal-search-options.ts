import type { SearchAddon } from '@xterm/addon-search'

type SearchOptions = NonNullable<Parameters<SearchAddon['findNext']>[1]>

// Why: xterm needs hex colors; explicit highlights stay visible over terminal themes (#612).
const SEARCH_DECORATIONS = {
  matchBackground: '#5c4a00',
  matchBorder: '#5c4a00',
  matchOverviewRuler: '#ffcc00',
  activeMatchBackground: '#c4580e',
  activeMatchBorder: '#ffcf6b',
  activeMatchColorOverviewRuler: '#ff9900'
}

/** Every search step needs decorations: without them xterm reports no results change. */
export function terminalSearchOptions(
  { caseSensitive, regex }: Pick<SearchOptions, 'caseSensitive' | 'regex'>,
  incremental = false
): SearchOptions {
  return { caseSensitive, regex, incremental, decorations: { ...SEARCH_DECORATIONS } }
}
