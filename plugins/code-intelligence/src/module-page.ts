import { moduleFactsSchema, type ModuleFacts } from './extraction/module-facts'
import { moduleLinksSchema, type LinkTarget, type ModuleLinks } from './resolution/module-links'
import type { IndexStore, StoredModule } from './store/index-store'

export const MODULE_SECTIONS = [
  'symbols',
  'imports',
  'exports',
  'calls',
  'guards',
  'regions',
  'exits',
  'effects',
  'tests',
  'handoffs',
  'declarations'
] as const

export type ModuleSection = (typeof MODULE_SECTIONS)[number]

/** Keeps one answer readable for an agent and small enough for every way it can travel. */
const PAGE_BYTES = 48 * 1024

type Row = { index: number }

/** The rows of one section, with numbers replaced by the names and targets they stand for. */
function sectionRows(
  section: ModuleSection,
  facts: ModuleFacts,
  { targets, ...links }: ModuleLinks
): Row[] {
  const nameOf = (symbol: number | null) => (symbol === null ? null : facts.symbols[symbol]!.name)
  const target = (at: number): LinkTarget => targets[at]!
  const owned = <T extends { owner: number | null }>(row: T, index: number) => ({
    ...row,
    index,
    owner: nameOf(row.owner)
  })
  switch (section) {
    case 'symbols': {
      const linked = new Map(links.symbols.map((one) => [one.symbol, one]))
      return facts.symbols.map(
        (
          { alias: _alias, base: _base, holds: _holds, code: _code, numbers: _numbers, ...symbol },
          index
        ) => {
          const { alias, base } = linked.get(index) ?? {}
          return {
            ...symbol,
            index,
            parent: nameOf(symbol.parent),
            ...(alias === undefined ? {} : { alias: target(alias) }),
            ...(base === undefined ? {} : { base: target(base) })
          }
        }
      )
    }
    case 'imports':
      return facts.imports.map((row, index) => ({
        ...owned(row, index),
        target: target(links.imports[index]!)
      }))
    case 'exports':
      return facts.exports.map((row, index) => ({
        index,
        name: row.kind === 'star' ? '*' : row.name,
        target: target(links.exports[index]!)
      }))
    case 'calls':
      return facts.calls.map(({ onRejected: _onRejected, ...row }, index) => ({
        ...owned(row, index),
        target: target(links.calls[index]!.target),
        callbacks: row.callbacks.map(nameOf),
        passes: links.calls[index]!.passes.map(target)
      }))
    case 'effects':
      return facts.effects.map((row, index) => {
        const at = links.effects[index]!
        return { ...owned(row, index), target: at === null ? null : target(at) }
      })
    case 'tests':
      return facts.tests.map((row, index) => ({ ...owned(row, index), body: nameOf(row.body) }))
    case 'handoffs':
      return facts.handoffs.map(({ call, transport, role, certain, forwarded }, index) => {
        const { handler, exposes, ...known } = links.handoffs[index]!
        const { owner, range } = facts.calls[call]!
        return {
          index,
          call,
          owner: nameOf(owner),
          range,
          transport,
          role,
          certain,
          ...(forwarded ? { forwarded } : {}),
          ...known,
          ...(handler === undefined ? {} : { handler: target(handler) }),
          // A preload script can hand out a thousand functions. trace_flow finds each by its name.
          ...(exposes ? { exposed: exposes.length } : {})
        }
      })
    case 'declarations':
      return (facts.plugin?.declarations ?? []).map((row, index) => ({ ...row, index }))
    case 'regions':
      return facts.regions.map(owned)
    // The terms of a condition name symbols by their number. compare_behavior gives them in full.
    case 'guards':
      return facts.guards.map(({ condition: _condition, ...row }, index) => owned(row, index))
    case 'exits':
      return facts.exits.map(
        ({ condition: _condition, value: _value, code: _code, ...row }, index) => owned(row, index)
      )
  }
}

/** One page of a module's facts, or null when a stored part of the module is gone or damaged. */
export function modulePage(
  store: IndexStore,
  module: StoredModule,
  section: ModuleSection,
  from: number
): { state: ModuleFacts['state']; items: Row[]; total: number; cursor: string | null } | null {
  const facts = moduleFactsSchema.safeParse(store.body(module.facts))
  const links = moduleLinksSchema.safeParse(store.body(module.links))
  if (!facts.success || !links.success) {
    return null
  }
  const rows = sectionRows(section, facts.data, links.data)
  let end = from
  for (let size = 0; end < rows.length; end += 1) {
    size += Buffer.byteLength(JSON.stringify(rows[end]))
    if (size > PAGE_BYTES && end > from) {
      break
    }
  }
  return {
    state: facts.data.state,
    items: rows.slice(from, end),
    total: rows.length,
    cursor: end < rows.length ? String(end) : null
  }
}
