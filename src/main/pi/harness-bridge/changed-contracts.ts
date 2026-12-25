// Tells what an edit changed for the code around it: names that came, went or promise something else,
// apart from code that only does something else than before.

import type { z } from 'zod'
import type { ContractChange } from '../../../shared/harness-bridge/change-impact-contract'
import { followChange, written, type Declared } from './declared-change-reach'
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
      target.to === 'symbol' && target.path === path && target.symbol
        ? [written(target.symbol)]
        : []
    )
  )
}

/** Names the file passes on from another file. */
function passedOn({ exports }: ModuleOutline, path: string): string[] {
  return exports.flatMap(({ name, target }) =>
    target.to === 'symbol' && target.path === path ? [] : [name]
  )
}

type Names = ReadonlySet<string>

const SPECIFIER = /\b(?:from|import|require)\s*\(?\s*['"]([^'"\n]+)['"]/g
const specifiers = (text: string) => [...text.matchAll(SPECIFIER)].map(([, from]) => from)

/** Whether a file stopped importing or passing on from some module, which shows in no declaration. */
export function dropsModule(before: string, after: string): boolean {
  const still = new Set(specifiers(after))
  return specifiers(before).some((from) => !still.has(from))
}

/** Without functions written inside another, whose own change already says it. */
const declared = ({ symbols }: ModuleOutline) => symbols.filter(({ name }) => !name.includes('>'))

/** Whether other files can use the declaration, or the member of one. */
const isOut = ({ name, sealed }: Declared, exported: Names): boolean =>
  !sealed && exported.has(written(containerOf(name)))

/** Kinds whose signature is all their text, so any other edit in them is only layout or a comment. */
const ONLY_SIGNATURE = new Set(['enum', 'enum_member', 'interface', 'type'])

/** `inferring` names exports whose type may have changed with a value they use. */
export function changedContracts(
  path: string,
  before: ModuleOutline,
  after: ModuleOutline,
  text: string | null
): { changes: ContractChange[]; inferring: string[] } {
  const known = new Map(declared(before).map((symbol) => [symbol.name, symbol]))
  const now = new Map(declared(after).map((symbol) => [symbol.name, symbol]))
  const [wasExported, isExported] = [exportedNames(before, path), exportedNames(after, path)]
  const changes: ContractChange[] = []
  for (const [name, symbol] of now) {
    const old = known.get(name)
    const [exported, wasOut] = [isOut(symbol, isExported), old ? isOut(old, wasExported) : false]
    const add = (change: ContractChange['change']) =>
      changes.push({
        path,
        symbol: name,
        line: symbol.range[0],
        change,
        exported: change === 'removed' || exported
      })
    if (wasOut && !exported) {
      add('removed')
    } else if (!old || (exported && !wasOut)) {
      // Nothing outside could use a new name yet, and inside its file the compiler says enough.
      if (exported) {
        add('added')
      }
    } else if (old.signature !== symbol.signature) {
      add('signature')
    } else if (old.digest !== symbol.digest && !ONLY_SIGNATURE.has(symbol.kind)) {
      add('body')
    }
  }
  for (const [name, symbol] of known) {
    if (!now.has(name) && isOut(symbol, wasExported)) {
      changes.push({ path, symbol: name, line: null, change: 'removed', exported: true })
    }
  }
  const still = new Set([...passedOn(after, path), ...isExported])
  for (const name of passedOn(before, path)) {
    if (!still.has(name)) {
      changes.push({ path, symbol: name, line: null, change: 'removed', exported: true })
    }
  }
  const said = changes.filter(({ symbol, change }) => !isSaidByAnother(symbol, change, changes))
  if (text === null) {
    return { changes: said, inferring: [] }
  }
  const changed = said.filter(
    // For the rest of its file a private member never counted, and what is only hidden now is the same.
    ({ symbol, change, line }) =>
      (change === 'signature' && !now.get(symbol)?.sealed) ||
      (change === 'removed' && (line === null || symbol !== containerOf(symbol)))
  )
  const { reached, inferring } = followChange(
    new Set(changed.map(({ symbol }) => containerOf(symbol))),
    [...now.values()].filter(({ name }) => name === containerOf(name)),
    (name) => (now.get(name) ?? known.get(name))?.kind,
    isExported,
    text
  )
  const through = reached.filter(({ name }) => isExported.has(written(name)) && known.has(name))
  const names = new Set(through.map(({ name }) => name))
  return {
    changes: [
      ...said.filter(({ symbol, change }) => change !== 'body' || !names.has(symbol)),
      ...through.map(({ name, range }): ContractChange => ({
        path,
        symbol: name,
        line: range[0],
        change: 'through',
        exported: true
      }))
    ],
    inferring: inferring.flatMap(({ name }) =>
      isExported.has(written(name)) && known.has(name) ? [name] : []
    )
  }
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
        ? change === 'body' && other.change !== 'added' && containerOf(other.symbol) === symbol
        : other.symbol === container && other.change === change && change !== 'body')
  )
}
