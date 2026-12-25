// Tells what an edit changed for the code around it: names that came, went or promise something else,
// apart from code that only does something else than before.

import type { z } from 'zod'
import type { ContractChange } from '../../../shared/harness-bridge/change-impact-contract'
import { columnOf } from './chat-language-tools'
import { sourceLines } from './introduced-diagnostics'
import type { moduleExports, moduleSymbols } from './impact-plugin-answers'

/** One file as an index of it says. */
export type ModuleOutline = {
  symbols: z.infer<typeof moduleSymbols>['items']
  exports: z.infer<typeof moduleExports>['items']
}

export const NO_OUTLINE: ModuleOutline = { symbols: [], exports: [] }

/** What a member belongs to, by its name. */
export const containerOf = (name: string): string => name.split('.')[0] ?? name

function exportedNames({ exports }: ModuleOutline, path: string): Set<string> {
  return new Set(
    exports.flatMap(({ target }) =>
      target.to === 'symbol' && target.path === path && target.symbol ? [target.symbol] : []
    )
  )
}

/** Names the file passes on from another file. */
function passedOn({ exports }: ModuleOutline, path: string): string[] {
  return exports.flatMap(({ name, target }) =>
    target.to === 'symbol' && target.path === path ? [] : [name]
  )
}

/** Without functions written inside another, whose own change already says it. */
const declared = ({ symbols }: ModuleOutline) => symbols.filter(({ name }) => !name.includes('>'))

export function changedContracts(
  path: string,
  before: ModuleOutline,
  after: ModuleOutline,
  text: string | null
): ContractChange[] {
  const known = new Map(declared(before).map((symbol) => [symbol.name, symbol]))
  const now = new Map(declared(after).map((symbol) => [symbol.name, symbol]))
  const [wasExported, isExported] = [exportedNames(before, path), exportedNames(after, path)]
  const changes: ContractChange[] = []
  const add = (symbol: string, line: number | null, change: ContractChange['change']) => {
    const names = change === 'removed' ? wasExported : isExported
    changes.push({ path, symbol, line, change, exported: names.has(containerOf(symbol)) })
  }
  for (const [name, { signature, digest, range }] of now) {
    const old = known.get(name)
    const [exported, wasOut] = [isExported, wasExported].map((names) =>
      names.has(containerOf(name))
    )
    if (wasOut && !exported) {
      add(name, range[0], 'removed')
    } else if (!old || (exported && !wasOut)) {
      // Nothing outside could use a new name yet, and inside its file the compiler says enough.
      if (exported) {
        add(name, range[0], 'added')
      }
    } else if (old.signature !== signature) {
      add(name, range[0], 'signature')
    } else if (old.digest !== digest) {
      add(name, range[0], 'body')
    }
  }
  for (const [name] of known) {
    if (!now.has(name) && wasExported.has(containerOf(name))) {
      add(name, null, 'removed')
    }
  }
  const still = new Set([...passedOn(after, path), ...isExported])
  for (const name of passedOn(before, path)) {
    if (!still.has(name)) {
      changes.push({ path, symbol: name, line: null, change: 'removed', exported: true })
    }
  }
  const said = changes.filter(({ symbol, change }) => !isSaidByAnother(symbol, change, changes))
  return [...said, ...(text === null ? [] : changedThrough(path, text, after, isExported, said))]
}

const TYPES = new Set(['class', 'enum', 'interface', 'type'])

/** What the file exports that uses a type of it that changed. An index follows calls, not types. */
function changedThrough(
  path: string,
  text: string,
  after: ModuleOutline,
  isExported: ReadonlySet<string>,
  changes: readonly ContractChange[]
): ContractChange[] {
  const changed = new Set(
    changes.flatMap(({ symbol, change }) =>
      change === 'signature' || change === 'removed' ? [containerOf(symbol)] : []
    )
  )
  const symbols = declared(after)
  const types = symbols.filter(({ name, kind }) => TYPES.has(kind) && changed.has(name))
  const lines = sourceLines(text)
  const uses = ([first, , last]: (typeof symbols)[number]['range'], type: string) =>
    lines.slice(first - 1, last).some((line) => columnOf(line, 1, type) !== null)
  return symbols
    .filter(
      ({ name, range }) =>
        name === containerOf(name) &&
        isExported.has(name) &&
        !changed.has(name) &&
        types.some((type) => uses(range, type.name))
    )
    .map(({ name, range }) => ({
      path,
      symbol: name,
      line: range[0],
      change: 'through',
      exported: true
    }))
}

/** A changed member changes the text of what holds it, and what is gone takes its members along. */
function isSaidByAnother(
  symbol: string,
  change: ContractChange['change'],
  changes: readonly ContractChange[]
): boolean {
  const container = containerOf(symbol)
  return changes.some(
    (other) =>
      other.symbol !== symbol &&
      (container === symbol
        ? change === 'body' && containerOf(other.symbol) === symbol
        : other.symbol === container && other.change === change && change !== 'body')
  )
}
