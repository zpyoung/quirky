import type { ModuleContract, ModuleFacts, Reference } from '../extraction/module-facts'
import { linkedHandoff } from './handoff-linking'
import type { LinkTarget, ModuleLinks } from './module-links'
import type { ModuleResolution } from './module-resolver'

/** What the linker may look at. Every contract it asks for is a dependency of the result. */
type LinkedModules = {
  /** Null when the file could not be indexed. */
  contract: (path: string) => ModuleContract | null
  resolve: (importer: string, specifier: string) => ModuleResolution
}

export type View = Pick<ModuleContract, 'symbols' | 'imports' | 'exports' | 'commonJs'> & {
  path: string
  /** Symbols by the one they are a member of. */
  members: ReadonlyMap<number | null, readonly number[]>
}

function moduleView(path: string, contract: Omit<View, 'path' | 'members'>): View {
  const { symbols, imports, exports, commonJs } = contract
  const members = Map.groupBy(symbols.keys(), (symbol) => symbols[symbol]!.parent)
  return { path, symbols, imports, exports, commonJs, members }
}

/** One property read. `instance` members can be overridden, `super` ones skip the class itself. */
type Access = { name: string; on: 'value' | 'instance' | 'super' }

/** Reference states one name may pass through. More than this is no code a person wrote. */
const MAX_HOPS = 256

const CALLABLE: ReadonlySet<string> = new Set(['function', 'callback', 'method', 'constructor'])
const TYPES: ReadonlySet<string> = new Set(['interface', 'type'])

function accesses(names: readonly string[], first: Access['on'] = 'value'): Access[] {
  return names.map((name, at) => ({ name, on: at === 0 ? first : 'value' }))
}

function namesOf(rest: readonly Access[]): string[] {
  return rest.map(({ name }) => name)
}

function unresolved(
  reason: Extract<LinkTarget, { to: 'unresolved' }>['reason'],
  rest: readonly Access[]
): LinkTarget {
  return { to: 'unresolved', reason, members: namesOf(rest) }
}

function dynamic(
  reason: Extract<LinkTarget, { to: 'dynamic' }>['reason'],
  rest: readonly Access[]
): LinkTarget {
  return { to: 'dynamic', reason, members: namesOf(rest) }
}

/** One target when all agree, otherwise the candidates. */
function combined(targets: readonly LinkTarget[]): LinkTarget {
  const distinct = [...new Map(targets.map((one) => [JSON.stringify(one), one])).values()]
  // A second way to a state already visited ends as a cycle, and would end where the first did.
  const ended = distinct.filter((one) => !(one.to === 'unresolved' && one.reason === 'cycle'))
  const [only = distinct[0]!, ...others] = ended
  if (others.length === 0) {
    return only
  }
  const symbols = ended.filter((one) => one.to === 'symbol')
  return {
    to: 'ambiguous',
    candidates: symbols.map(({ path, symbol }) => ({ path, symbol })),
    complete: symbols.length === ended.length
  }
}

/** Follows one name through aliases, re-exports and base classes. */
class ReferenceWalk {
  private readonly visited = new Set<string>()

  constructor(
    private readonly modules: LinkedModules,
    private readonly view: (path: string) => View | null
  ) {}

  reference(view: View, target: Reference, rest: readonly Access[] = []): LinkTarget {
    switch (target.to) {
      case 'global':
        return { to: 'global', members: [...target.members, ...namesOf(rest)] }
      case 'dynamic':
        return dynamic(target.reason, [...accesses(target.members), ...rest])
      case 'import':
        return this.import(view, target.import, [...accesses(target.members), ...rest])
      case 'symbol': {
        const on = target.instance ? (target.inherited ? 'super' : 'instance') : 'value'
        const all = [...accesses(target.members, on), ...rest]
        return target.inherited
          ? this.inherited(view, target.symbol, all)
          : this.symbol(view, target.symbol, all)
      }
    }
  }

  /** Ends a walk that comes back to where it has been. A null symbol stands for the whole module. */
  private repeated(path: string, symbol: number | null, rest: readonly Access[]) {
    const state = JSON.stringify([path, symbol, rest])
    if (this.visited.has(state)) {
      return unresolved('cycle', rest)
    }
    this.visited.add(state)
    return this.visited.size > MAX_HOPS ? dynamic('long_path', rest) : null
  }

  private import(view: View, index: number, rest: readonly Access[]): LinkTarget {
    const { specifier } = view.imports[index]!
    if (specifier === null) {
      return dynamic('computed_specifier', rest)
    }
    const found = this.modules.resolve(view.path, specifier)
    switch (found.to) {
      case 'external':
        return { to: 'external', specifier, members: namesOf(rest) }
      case 'missing':
        return unresolved('module_not_found', rest)
      case 'file':
        return { to: 'file', path: found.path }
      case 'module':
        return this.module(found.path, rest)
    }
  }

  private module(path: string, rest: readonly Access[]): LinkTarget {
    const repeated = this.repeated(path, null, rest)
    if (repeated) {
      return repeated
    }
    const view = this.view(path)
    if (!view) {
      return unresolved('unindexed_module', rest)
    }
    const whole = view.exports.filter((entry) => entry.kind !== 'star' && entry.name === '=')
    const [first, ...inner] = rest
    if (!first) {
      return whole.length > 0 ? this.exports(view, whole, rest) : { to: 'module', path }
    }
    if (whole.length > 0) {
      // Importing `default` from CommonJS gives what `module.exports` holds.
      return this.exports(view, whole, first.name === 'default' ? inner : rest)
    }
    if (view.commonJs && first.name === 'default') {
      return this.module(path, inner)
    }
    return this.named(path, first, inner)
  }

  /** Looks for an export in a module and in every module its star exports repeat. */
  private named(path: string, first: Access, inner: readonly Access[]): LinkTarget {
    const rest = [first, ...inner]
    const queue = [path]
    const seen = new Set(queue)
    const found: LinkTarget[] = []
    let missing: LinkTarget = unresolved('export_not_found', rest)
    for (const at of queue) {
      const view = this.view(at)
      if (!view) {
        missing = unresolved('unindexed_module', rest)
        continue
      }
      const own = view.exports.filter((entry) => entry.kind !== 'star' && entry.name === first.name)
      if (own.length > 0) {
        found.push(this.exports(view, own, inner))
        continue
      }
      if (first.name === 'default') {
        continue
      }
      for (const entry of view.exports) {
        const specifier = entry.kind === 'star' ? view.imports[entry.import]!.specifier : null
        if (specifier === null) {
          continue
        }
        const next = this.modules.resolve(at, specifier)
        if (next.to === 'module' && !seen.has(next.path)) {
          seen.add(next.path)
          queue.push(next.path)
        } else if (next.to === 'external') {
          missing = dynamic('external_star', rest)
        } else if (next.to === 'missing') {
          missing = unresolved('module_not_found', rest)
        }
      }
    }
    return found.length > 0 ? combined(found) : missing
  }

  private exports(
    view: View,
    entries: readonly ModuleContract['exports'][number][],
    rest: readonly Access[]
  ): LinkTarget {
    return combined(
      entries.flatMap((entry) => {
        switch (entry.kind) {
          case 'symbols':
            return [this.declarations(view, entry.symbols, rest)]
          case 'reference':
            return [this.reference(view, entry.target, rest)]
          case 'star':
            return []
        }
      })
    )
  }

  /** One name can stand for a function, a namespace and a type at once. */
  declarations(view: View, symbols: readonly number[], rest: readonly Access[]): LinkTarget {
    const values = symbols.filter((symbol) => !TYPES.has(view.symbols[symbol]!.kind))
    const usable = values.length > 0 ? values : symbols.slice(0, 1)
    const [first] = rest
    const fitting = first
      ? usable.filter((symbol) => this.members(view, symbol, first).length > 0)
      : usable.filter((symbol) => view.symbols[symbol]!.kind !== 'namespace')
    const chosen = fitting.length > 0 ? fitting : usable.slice(0, 1)
    return combined(chosen.map((symbol) => this.symbol(view, symbol, rest)))
  }

  private members(view: View, parent: number, { name, on }: Access): number[] {
    const isClass = view.symbols[parent]!.kind === 'class'
    const found = (view.members.get(parent) ?? []).filter((at) => {
      const symbol = view.symbols[at]!
      return symbol.member === name && (!isClass || (symbol.static === true) === (on === 'value'))
    })
    const readable = found.filter((at) => view.symbols[at]!.kind !== 'setter')
    return readable.length > 0 ? readable : found
  }

  private symbol(view: View, index: number, rest: readonly Access[]): LinkTarget {
    const repeated = this.repeated(view.path, index, rest)
    if (repeated) {
      return repeated
    }
    const symbol = view.symbols[index]!
    if (symbol.alias && !symbol.reassigned) {
      return this.reference(view, symbol.alias, rest)
    }
    const [first, ...inner] = rest
    const own: LinkTarget = {
      to: 'symbol',
      path: view.path,
      symbol: symbol.name,
      kind: symbol.kind,
      signature: symbol.signature,
      certainty: symbol.reassigned ? 'reassigned' : 'exact'
    }
    if (!first) {
      return own
    }
    if (inner.length === 0 && CALLABLE.has(symbol.kind) && /^(?:call|apply)$/.test(first.name)) {
      return own
    }
    if (symbol.reassigned) {
      return dynamic('value_member', rest)
    }
    const members = this.members(view, index, first)
    if (members.length === 0) {
      if (symbol.kind === 'class' && symbol.base) {
        return this.inherited(view, index, rest)
      }
      if (symbol.kind === 'class' && first.on === 'super' && first.name === 'constructor') {
        return own
      }
      return symbol.kind === 'enum' || symbol.kind === 'namespace'
        ? unresolved('member_not_found', rest)
        : dynamic('value_member', rest)
    }
    const target = this.declarations(view, members, inner)
    const replaceable =
      first.on === 'instance' && members.some((member) => !view.symbols[member]!.sealed)
    return replaceable && target.to === 'symbol' && target.certainty === 'exact'
      ? { ...target, certainty: 'overridable' }
      : target
  }

  private inherited(view: View, index: number, rest: readonly Access[]): LinkTarget {
    const { base } = view.symbols[index]!
    return base ? this.reference(view, base, rest) : dynamic('value_member', rest)
  }
}

/** Resolves every name in one module. The answer depends on nothing but what it asks for. */
export function linkModule(
  path: string,
  facts: ModuleFacts,
  modules: LinkedModules
): { links: ModuleLinks; consulted: string[] } {
  const own = moduleView(path, facts)
  const views = new Map<string, View | null>([[path, facts.state === 'failed' ? null : own]])
  const view = (at: string): View | null => {
    const known = views.get(at)
    if (known !== undefined) {
      return known
    }
    const contract = modules.contract(at)
    const other = contract && contract.state !== 'failed' ? moduleView(at, contract) : null
    views.set(at, other)
    return other
  }
  const targets = new Map<string, number>()
  const list: LinkTarget[] = []
  const intern = (target: LinkTarget): number => {
    const key = JSON.stringify(target)
    const known = targets.get(key)
    if (known !== undefined) {
      return known
    }
    targets.set(key, list.length)
    return list.push(target) - 1
  }
  const read = (target: Reference) => new ReferenceWalk(modules, view).reference(own, target)
  const imported = (index: number): LinkTarget => {
    const { specifier } = facts.imports[index]!
    if (specifier === null) {
      return dynamic('computed_specifier', [])
    }
    const found = modules.resolve(path, specifier)
    switch (found.to) {
      case 'external':
        return { to: 'external', specifier, members: [] }
      case 'missing':
        return unresolved('module_not_found', [])
      default:
        return found
    }
  }
  const linking = {
    read,
    view,
    intern,
    symbol: (at: View, symbol: number) =>
      new ReferenceWalk(modules, view).declarations(at, [symbol], [])
  }
  const links = {
    imports: facts.imports.map((_, index) => intern(imported(index))),
    names: facts.imports.map(({ names }, index) =>
      names.map(({ imported: name }) =>
        intern(read({ to: 'import', import: index, members: name === '*' ? [] : [name] }))
      )
    ),
    exports: facts.exports.map((entry) => {
      switch (entry.kind) {
        case 'star':
          return intern(imported(entry.import))
        case 'reference':
          return intern(read(entry.target))
        case 'symbols':
          return intern(new ReferenceWalk(modules, view).declarations(own, entry.symbols, []))
      }
    }),
    calls: facts.calls.map(({ target, passes }) => {
      const callee = read(target)
      return {
        target: intern(
          // Calling `store.items()` on a getter runs whatever the getter returned.
          callee.to === 'symbol' && callee.kind === 'getter'
            ? dynamic('accessor_value', [])
            : callee
        ),
        passes: passes.map((one) => intern(read(one)))
      }
    }),
    handoffs: facts.handoffs.map((handoff) => linkedHandoff(handoff, linking)),
    effects: facts.effects.map(({ target }) => (target ? intern(read(target)) : null)),
    symbols: facts.symbols.flatMap(({ alias, base }, symbol) =>
      alias || base
        ? [
            {
              symbol,
              ...(alias ? { alias: intern(read(alias)) } : {}),
              ...(base ? { base: intern(read(base)) } : {})
            }
          ]
        : []
    )
  }
  const consulted = [...views.keys()].filter((at) => at !== path).sort()
  return { links: { targets: list, ...links }, consulted }
}
