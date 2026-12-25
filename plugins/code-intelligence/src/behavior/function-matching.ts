import type { SymbolKind } from '../extraction/module-facts'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import type { FunctionSteps, Translate } from './function-steps'

/** One file in both sources, or in one of them. */
export type ModulePair = { before: IndexedModule | null; after: IndexedModule | null }
export type Basis = 'name' | 'same_code' | 'similar'
export type FunctionPair = { before: FlowNode; after: FlowNode; basis: Basis }
/** Functions that may be the same one, where nothing in the source decides which. */
export type AmbiguousMatch = { before: FlowNode[]; after: FlowNode[] }

export type FunctionMatches = {
  pairs: FunctionPair[]
  ambiguous: AmbiguousMatch[]
  removed: FlowNode[]
  added: FlowNode[]
  /** Gives a declaration of the earlier source the name it has in the later one. */
  translate: Translate
}

const FUNCTIONS: ReadonlySet<SymbolKind> = new Set([
  'function',
  'callback',
  'method',
  'constructor',
  'getter',
  'setter'
])
const SIMILAR = 0.6
/** How much better the best match has to be than the next one. */
const MARGIN = 0.15
/** How much of a function has to come from another one to be a part of it. */
const PART = 0.5
/** And how much of the other one that has to be, so that a common line or two is no split. */
const SHARE = 0.2
/** Comparing every function with every other gets slow, and says less the more there are. */
const MAX_LOOSE = 300

type Profile = { node: FlowNode; code: string | undefined; local: string; parts: string[] }

export function nameOf({ module, symbol }: FlowNode): string {
  return symbol === null ? '' : module.facts.symbols[symbol]!.name
}

export function pathName(node: FlowNode): string {
  return `${node.module.path}#${nameOf(node)}`
}

/** Functions of one source, ready to look up by what a call names. */
export function byPathName(nodes: readonly FlowNode[]): Map<string, FlowNode> {
  return new Map(nodes.map((node) => [pathName(node), node]))
}

/** The function a name belongs to, and the name inside it without its number among equals. */
function placed(name: string): { around: string; local: string } {
  const at = name.lastIndexOf('>')
  return { around: name.slice(0, Math.max(at, 0)), local: name.slice(at + 1).replace(/#\d+$/, '') }
}

/** The name a function would keep in another file or under another number. */
export function localName(node: FlowNode): string {
  return placed(nameOf(node)).local.split('.').at(-1)!
}

/** What a function does, in parts. The more there are, the less two functions are equal by chance. */
export function functionParts(
  node: FlowNode,
  steps: FunctionSteps,
  translate?: Translate
): string[] {
  const { facts } = node.module
  return [
    ...steps
      .of(node, translate)
      .flatMap(({ key, conditions }) => [key, ...conditions.map((one) => one.key)]),
    ...facts.statements.flatMap(({ owner, code }) => (owner === node.symbol ? [code] : []))
  ]
}

/** Two short functions can be equal by chance, so an equal body with another name has to say something. */
export function isMoreThanChance(sameName: boolean, parts: number): boolean {
  return sameName || parts > 2
}

export function functionsIn(module: IndexedModule | null): FlowNode[] {
  return (module?.facts.symbols ?? []).flatMap(({ kind, code }, symbol) =>
    module && FUNCTIONS.has(kind) && code !== undefined ? [{ module, symbol }] : []
  )
}

/** The share of two lists that both have, counting repeats. */
function shared(a: readonly string[], b: readonly string[]): number {
  const left = Map.groupBy(b, (one) => one)
  return a.filter((one) => left.get(one)?.pop() !== undefined).length
}

function similarity(a: Profile, b: Profile): number {
  const both = shared(a.parts, b.parts)
  const all = a.parts.length + b.parts.length - both
  return all === 0 ? 0 : both / all
}

/** Classes, constants and other names that went to another file unchanged, when only one can be meant. */
function movedDeclarations(modules: readonly ModulePair[]): (readonly [string, string])[] {
  const names = (module: IndexedModule | null, other: IndexedModule | null) =>
    (module?.facts.symbols ?? []).flatMap(({ kind, name }) =>
      module &&
      !FUNCTIONS.has(kind) &&
      !(other?.path === module.path && other.symbol(name) !== null)
        ? [{ key: `${kind} ${name}`, at: `${module.path}#${name}` }]
        : []
    )
  const earlier = modules.flatMap(({ before, after }) => names(before, after))
  const later = Map.groupBy(
    modules.flatMap(({ before, after }) => names(after, before)),
    ({ key }) => key
  )
  const twins = Map.groupBy(earlier, ({ key }) => key)
  return earlier.flatMap(({ key, at }) => {
    const [match, ...others] = later.get(key) ?? []
    return match && others.length === 0 && twins.get(key)?.length === 1
      ? [[at, match.at] as const]
      : []
  })
}

/** Pairs the functions of two sources by name, then by what they do, and keeps doubt as doubt. */
export class FunctionMatching {
  private readonly pairs: FunctionPair[] = []
  private readonly ambiguous: AmbiguousMatch[] = []

  constructor(
    private readonly before: FunctionSteps,
    private readonly after: FunctionSteps
  ) {}

  match(modules: readonly ModulePair[]): FunctionMatches {
    const loose = modules.map((pair) => this.named(pair))
    const removed = new Set(loose.flatMap((one) => one.removed))
    const added = new Set(loose.flatMap((one) => one.added))
    const profiles = {
      before: [...removed].map((node) => this.profile(node, this.before)),
      after: [...added].map((node) => this.profile(node, this.after))
    }
    const take = (match: FunctionPair) => {
      this.pairs.push(match)
      removed.delete(match.before)
      added.delete(match.after)
    }
    const left = () => ({
      before: profiles.before.filter(({ node }) => removed.has(node)),
      after: profiles.after.filter(({ node }) => added.has(node))
    })
    this.sameCode(left(), take)
    const rest = left()
    if (rest.before.length <= MAX_LOOSE && rest.after.length <= MAX_LOOSE) {
      // First, or the largest part of a function that was split would pass for all of it.
      this.parts(rest, (match) => {
        this.ambiguous.push(match)
        match.before.forEach((node) => removed.delete(node))
        match.after.forEach((node) => added.delete(node))
      })
      this.similar(left(), take)
    }
    const renamed = new Map([
      ...movedDeclarations(modules),
      ...this.pairs.map((pair) => [pathName(pair.before), pathName(pair.after)] as const)
    ])
    const { ambiguous, pairs } = this
    return {
      pairs,
      ambiguous,
      removed: [...removed],
      added: [...added],
      translate: (path, symbol) => renamed.get(`${path}#${symbol}`) ?? `${path}#${symbol}`
    }
  }

  /** Pairs functions of one file that kept their name, and callbacks by where they are written. */
  private named({ before, after }: ModulePair): { removed: FlowNode[]; added: FlowNode[] } {
    const own = Map.groupBy(functionsIn(before), (node) => placed(nameOf(node)).around)
    const other = Map.groupBy(functionsIn(after), (node) => placed(nameOf(node)).around)
    const removed: FlowNode[] = []
    const added: FlowNode[] = []
    const scopes: [string, string][] = [['', '']]
    // Names of functions inside a function are only equal when the ones around them are a pair.
    const seen = new Set<string>()
    for (const [earlier, later] of scopes) {
      seen.add(earlier)
      const left = Map.groupBy(own.get(earlier) ?? [], (node) => placed(nameOf(node)).local)
      const right = Map.groupBy(other.get(later) ?? [], (node) => placed(nameOf(node)).local)
      for (const name of new Set([...left.keys(), ...right.keys()])) {
        const paired = this.inOrder(left.get(name) ?? [], right.get(name) ?? [])
        removed.push(...paired.removed)
        added.push(...paired.added)
        for (const pair of paired.pairs) {
          this.pairs.push({ ...pair, basis: 'name' })
          scopes.push([nameOf(pair.before), nameOf(pair.after)])
        }
      }
    }
    const reached = new Set(scopes.map(([, later]) => later))
    removed.push(...[...own].flatMap(([around, nodes]) => (seen.has(around) ? [] : nodes)))
    added.push(...[...other].flatMap(([around, nodes]) => (reached.has(around) ? [] : nodes)))
    return { removed, added }
  }

  /** Several functions can have one name, such as two callbacks of `on`. Equal code goes first. */
  private inOrder(before: FlowNode[], after: FlowNode[]) {
    const code = ({ module, symbol }: FlowNode) => module.facts.symbols[symbol!]!.code
    const rest = [...after]
    const pairs: { before: FlowNode; after: FlowNode }[] = []
    const changed = before.filter((node) => {
      const at = rest.findIndex((one) => code(one) === code(node))
      if (at !== -1) {
        pairs.push({ before: node, after: rest.splice(at, 1)[0]! })
      }
      return at === -1
    })
    // With one left on each side, or as many as before, their order tells them apart.
    const count = changed.length === rest.length ? changed.length : 0
    for (let at = 0; at < count; at += 1) {
      pairs.push({ before: changed[at]!, after: rest[at]! })
    }
    return { pairs, removed: changed.slice(count), added: rest.slice(count) }
  }

  private profile(node: FlowNode, steps: FunctionSteps): Profile {
    const { module, symbol } = node
    // The name alone, because the file a function calls into can have moved too.
    const local: Translate = (_path, name) => placed(name).local
    return {
      node,
      code: symbol === null ? undefined : module.facts.symbols[symbol]!.code,
      local: localName(node),
      parts: functionParts(node, steps, local)
    }
  }

  private sameCode(
    { before, after }: { before: Profile[]; after: Profile[] },
    take: (pair: FunctionPair) => void
  ): void {
    const earlier = Map.groupBy(before, ({ code }) => code)
    const later = Map.groupBy(after, ({ code }) => code)
    for (const [code, olds] of earlier) {
      const news = later.get(code) ?? []
      for (const one of olds) {
        const named = (list: Profile[]) => list.filter(({ local }) => local === one.local)
        const [match, ...others] = named(news).length > 0 ? named(news) : news
        const rivals = named(news).length > 0 ? named(olds) : olds
        const enough = isMoreThanChance(match?.local === one.local, one.parts.length)
        if (match && others.length === 0 && rivals.length === 1 && enough) {
          take({ before: one.node, after: match.node, basis: 'same_code' })
        }
      }
    }
  }

  private similar(
    { before, after }: { before: Profile[]; after: Profile[] },
    take: (pair: FunctionPair) => void
  ): void {
    const best = (one: Profile, others: readonly Profile[]) => {
      const [first, second] = others
        .map((other) => ({ other, score: similarity(one, other) }))
        .sort((a, b) => b.score - a.score)
      return first && first.score >= SIMILAR && first.score - (second?.score ?? 0) >= MARGIN
        ? first.other
        : null
    }
    for (const one of before) {
      const match = best(one, after)
      if (match && best(match, before) === one) {
        take({ before: one.node, after: match.node, basis: 'similar' })
      }
    }
  }

  /** A function that was split, or several that became one, has more than one counterpart. */
  private parts(
    { before, after }: { before: Profile[]; after: Profile[] },
    take: (match: AmbiguousMatch) => void
  ): void {
    const used = new Set<Profile>()
    const partsOf = (whole: Profile, others: readonly Profile[]) =>
      others.filter(
        (part) =>
          !used.has(part) &&
          shared(part.parts, whole.parts) >=
            Math.max(2, part.parts.length * PART, whole.parts.length * SHARE)
      )
    const claim = (whole: Profile, parts: readonly Profile[]) => {
      used.add(whole)
      parts.forEach((part) => used.add(part))
    }
    for (const one of before) {
      const parts = partsOf(one, after)
      if (parts.length > 1) {
        claim(one, parts)
        take({ before: [one.node], after: parts.map(({ node }) => node) })
      }
    }
    for (const one of after) {
      const parts = used.has(one) ? [] : partsOf(one, before)
      if (parts.length > 1) {
        claim(one, parts)
        take({ before: parts.map(({ node }) => node), after: [one.node] })
      }
    }
  }
}
