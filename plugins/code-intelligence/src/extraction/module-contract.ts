import type { ModuleContract, ModuleFacts, ModuleSymbol, Reference } from './module-facts'

/**
 * Keeps only what other modules can reach, so an edit to a private function leaves the contract,
 * and with it every importer, as it was.
 */
export function moduleContract(facts: ModuleFacts): ModuleContract {
  const symbols = new Map<number, number>()
  const imports = new Map<number, number>()
  const members = Map.groupBy(facts.symbols.keys(), (symbol) => facts.symbols[symbol]!.parent)
  const queue: number[] = []
  const keep = (symbol: number) => {
    if (!symbols.has(symbol)) {
      symbols.set(symbol, symbols.size)
      queue.push(symbol)
    }
    return symbols.get(symbol)!
  }
  const reference = (target: Reference): Reference => {
    if (target.to === 'symbol') {
      return { ...target, symbol: keep(target.symbol) }
    }
    if (target.to !== 'import') {
      return target
    }
    if (!imports.has(target.import)) {
      imports.set(target.import, imports.size)
    }
    return { ...target, import: imports.get(target.import)! }
  }
  const exports = facts.exports.map((entry) => {
    switch (entry.kind) {
      case 'symbols':
        return { ...entry, symbols: entry.symbols.map(keep) }
      case 'reference':
        return { ...entry, target: reference(entry.target) }
      case 'star': {
        const target = reference({ to: 'import', import: entry.import, members: [] })
        return { ...entry, import: target.to === 'import' ? target.import : entry.import }
      }
    }
  })
  const kept: ModuleSymbol[] = []
  for (let symbol = queue.shift(); symbol !== undefined; symbol = queue.shift()) {
    const {
      range: _range,
      digest: _digest,
      code: _code,
      async: _async,
      numbers: _numbers,
      ...visible
    } = facts.symbols[symbol]!
    kept.push({
      ...visible,
      ...(visible.alias ? { alias: reference(visible.alias) } : {}),
      ...(visible.base ? { base: reference(visible.base) } : {})
    })
    for (const member of members.get(symbol) ?? []) {
      if (!facts.symbols[member]!.sealed) {
        keep(member)
      }
    }
  }
  return {
    state: facts.state,
    // A member can be exported before the class it belongs to, so parents are renumbered last.
    symbols: kept.map((symbol) => ({
      ...symbol,
      parent: symbol.parent === null ? null : (symbols.get(symbol.parent) ?? null)
    })),
    imports: [...imports.keys()].map((index) => ({ specifier: facts.imports[index]!.specifier })),
    exports,
    commonJs: facts.commonJs
  }
}
