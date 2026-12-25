// Follows a change through the declarations of its own file that name what changed. An index only
// follows calls and imports, so it says nothing about a type made of another.

import type { z } from 'zod'
import type { moduleSymbols } from './impact-plugin-answers'
import { sourceLines } from './introduced-diagnostics'

export type Declared = z.infer<typeof moduleSymbols>['items'][number]
type Names = ReadonlySet<string>

const TYPES: Names = new Set(['class', 'enum', 'interface', 'type'])
/** What says its type by naming values, such as `typeof limits` or a schema made of others. */
const MADE_OF_VALUES: Names = new Set(['type', 'variable'])
const WORD = /[\p{ID_Continue}$]+/gu

/** A second declaration of a name, such as a type beside a value, is numbered: `Store#2`. */
export const written = (name: string): string => name.replace(/#\d+$/, '')

/** `reached` names what changed, however many declarations lie between. `inferring` uses a changed
 *  value whose uses the index doesn't follow, so only the compiler knows whether its type did. */
export function followChange(
  changed: Names,
  declared: readonly Declared[],
  kindOf: (name: string) => string | undefined,
  exported: Names,
  text: string
): { reached: Declared[]; inferring: Declared[] } {
  const lines = sourceLines(text)
  const open = declared.map((symbol) => {
    const [first, , last] = symbol.range
    const words = lines.slice(first - 1, last).flatMap((line) => line.match(WORD) ?? [])
    return { symbol, words: new Set(words) }
  })
  const isType = (name: string) => TYPES.has(kindOf(name) ?? '')
  const isFollowed = (name: string) => kindOf(name) === 'function' && exported.has(written(name))
  const all = new Set(changed)
  const reached: Declared[] = []
  for (let last = [...changed]; last.length > 0;) {
    const next = open.flatMap(({ symbol, words }) =>
      !all.has(symbol.name) &&
      last.some(
        (name) => words.has(written(name)) && (isType(name) || MADE_OF_VALUES.has(symbol.kind))
      )
        ? [symbol]
        : []
    )
    last = next.map(({ name }) => name)
    last.forEach((name) => all.add(name))
    reached.push(...next)
  }
  const values = [...all].filter((name) => !isType(name) && !isFollowed(name))
  const inferring = open.flatMap(({ symbol, words }) =>
    !all.has(symbol.name) && values.some((name) => words.has(written(name))) ? [symbol] : []
  )
  return { reached, inferring }
}
