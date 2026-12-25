import type { Condition, Reference, SourceRange, Term } from '../extraction/module-facts'
import { handedOver } from '../flow/flow-edge'
import {
  nodeKey,
  type FlowNode,
  type IndexedModule,
  type IndexedModules
} from '../flow/indexed-modules'
import type { ObservedSide } from './behavior-contract'
import type { Cited } from './found-change'
import { encloses } from './source-ranges'
import { asWritten, type StepCondition } from './function-steps'
import type { SourceReader } from './function-diff'

/** How far a timer's callback is followed back to the function that set the timer. */
const MAX_DEPTH = 6
const MAX_VISITS = 80
/** Predicates that call other predicates. */
const MAX_PREDICATES = 3

/** One question that decides whether the repeats go on. */
type RetryTerm = { key: string; cite: Cited }

/** A comparison inside a condition, and what has to come out of it for the repeats to go on. */
type Asked = {
  module: IndexedModule
  term: Term
  /** Null when another part of the condition can decide instead. */
  wanted: boolean | null
  /** Whether `&&` and `||` are mixed around it, where `wanted` is only the likelier reading. */
  mixed: boolean
  /** The whole condition around a timer or a call, or the comparison alone inside a predicate. */
  range: SourceRange
}

export type AskedCondition = { module: IndexedModule; condition: StepCondition }

/** A function that sets a timer which can lead back to it. */
export type RetryPolicy = {
  node: FlowNode
  timer: Cited
  conditions: AskedCondition[]
  /** `proven` when the file counts the compared value itself. A parameter only looks like a counter. */
  limit: { value: number; label: string; cites: Cited[]; term: Term; proven: boolean } | null
  delay: NonNullable<ObservedSide['delay']> & { cites: Cited[]; proven: boolean }
  terms: RetryTerm[]
  /** Set when a call on the way back was matched by the name of a method alone. */
  byName: boolean
}

type Way = { node: FlowNode; up: Way | null; byName: boolean; through: number | null }

/** A way from where it starts to where it ends. */
function waysTo(last: Way): Way[] {
  const ways: Way[] = []
  for (let way: Way | null = last; way; way = way.up) {
    ways.unshift(way)
  }
  return ways
}

function lastName(label: string): string {
  return label.split('.').at(-1)!
}

/** Finds the timers that make a function run again, and what bounds them. */
export class RetryPolicies {
  constructor(
    private readonly modules: IndexedModules,
    private readonly reader: SourceReader
  ) {}

  in(module: IndexedModule): RetryPolicy[] {
    return module.facts.calls.flatMap((call, at) => {
      const node = { module, symbol: call.owner }
      const policy = call.owner === null ? null : this.leadingTo(node, at, node)
      return policy ? [policy] : []
    })
  }

  /** What a timer repeats when its callback leads to a function, or null when it doesn't. */
  leadingTo(node: FlowNode, at: number, goal: FlowNode): RetryPolicy | null {
    const { module } = node
    const links = module.links.calls[at]!
    if (handedOver(module.target(links.target)) !== 'queued') {
      return null
    }
    const starts = [
      ...module.facts.calls[at]!.callbacks.map((symbol): FlowNode => ({ module, symbol })),
      ...links.passes.flatMap((pass) => {
        const target = module.target(pass)
        const passed = target.to === 'symbol' ? this.modules.node(target) : null
        return passed ? [passed] : []
      })
    ]
    const way = this.wayBack(starts, goal)
    return way && this.policy(node, at, way)
  }

  /** What a call runs on the way back to a function, or null when it isn't seen to get there. */
  wayFrom(
    { module }: FlowNode,
    at: number,
    goal: FlowNode
  ): { nodes: FlowNode[]; conditions: AskedCondition[] } | null {
    const target = module.target(module.links.calls[at]!.target)
    const start = target.to === 'symbol' ? this.modules.node(target) : null
    // A name alone doesn't show that a call gets back, and here nothing else would say so.
    const way = start && this.wayBack([start], goal, { byName: false })
    const ways = way ? waysTo(way) : []
    return way && { nodes: ways.map(({ node }) => node), conditions: this.along(ways) }
  }

  /** The calls that lead from a callback to a function, or null when none were found. */
  private wayBack(
    starts: readonly FlowNode[],
    goal: FlowNode,
    { byName: named }: { byName: boolean } = { byName: true }
  ): Way | null {
    const queue: { way: Way; depth: number }[] = starts.map((node) => ({
      way: { node, up: null, byName: false, through: null },
      depth: 0
    }))
    const seen = new Set(starts.map(nodeKey))
    for (const { way, depth } of queue) {
      if (nodeKey(way.node) === nodeKey(goal)) {
        return way
      }
      for (const { node, byName, through } of depth < MAX_DEPTH ? this.next(way.node) : []) {
        const key = nodeKey(node)
        if (!seen.has(key) && queue.length < MAX_VISITS && (named || !byName)) {
          seen.add(key)
          queue.push({ way: { node, up: way, byName, through }, depth: depth + 1 })
        }
      }
    }
    return null
  }

  private *next({ module, symbol }: FlowNode): Generator<Omit<Way, 'up'>> {
    for (const [at, call] of module.facts.calls.entries()) {
      if (call.owner !== symbol) {
        continue
      }
      const target = module.target(module.links.calls[at]!.target)
      const node = target.to === 'symbol' ? this.modules.node(target) : null
      if (node) {
        yield { node, byName: false, through: at }
      }
      const member = target.to === 'dynamic' ? target.members.at(-1) : undefined
      for (const [index, one] of module.facts.symbols.entries()) {
        if (member !== undefined && one.member === member && one.code !== undefined) {
          yield { node: { module, symbol: index }, byName: true, through: at }
        }
      }
    }
  }

  private policy(node: FlowNode, at: number, last: Way): RetryPolicy {
    const { module } = node
    const { range } = module.facts.calls[at]!
    const steps = this.reader.steps.of(node, asWritten)
    const own = steps.find((step) => step.kind === 'call' && step.at === at)
    const conditions = (own?.conditions ?? []).map((condition) => ({ module, condition }))
    const ways = waysTo(last)
    const all = [...conditions, ...this.along(ways)]
    const asked = this.questions(all)
    const limit = this.limit(asked)
    return {
      node,
      timer: { module, range, role: 'step' },
      conditions: all,
      limit,
      delay: this.delay(node, at),
      terms: this.terms(asked.filter(({ term }) => term !== limit?.term)),
      byName: ways.some((way) => way.byName)
    }
  }

  /** What has to hold for each call on a way to run. */
  private along(ways: readonly Way[]): AskedCondition[] {
    return ways.flatMap(({ up, through }) => {
      const from = up?.node
      const step =
        from &&
        this.reader.steps
          .of(from, asWritten)
          .find((one) => one.kind === 'call' && one.at === through)
      return from && step
        ? step.conditions.map((condition) => ({ module: from.module, condition }))
        : []
    })
  }

  /** The number that ends repeats which go on while these conditions hold. */
  limitOf(conditions: readonly AskedCondition[]): RetryPolicy['limit'] {
    return this.limit(this.questions(conditions))
  }

  private questions(conditions: readonly AskedCondition[]): Asked[] {
    return conditions.flatMap(({ module: from, condition }) => {
      const guard = condition.guard === null ? null : from.facts.guards[condition.guard]!
      return guard
        ? [...this.asked(from, guard.owner, guard.condition, condition.holds)].map((one) =>
            // A limit in the condition itself is cited as every other change cites that condition.
            one.module === from && encloses(condition.range, one.range)
              ? { ...one, range: condition.range }
              : one
          )
        : []
    })
  }

  /** A comparison that lets the repeats go on below a number and ends them once a value gets there. */
  private limit(asked: readonly Asked[]): RetryPolicy['limit'] {
    const { values } = this.reader
    for (const { module, term, wanted, mixed, range } of asked) {
      const { op, left, right } = term
      const held = right?.is === 'number' ? null : values.number(module, right)
      const value = right?.is === 'number' ? right.value : held?.value
      // A variable is no fixed number, and the size of a list counts no attempts.
      const varies =
        left.is === 'name' && !values.number(module, left) && !/\.(?:length|size)$/.test(left.label)
      if (value === undefined || !varies || wanted === null) {
        continue
      }
      const counted = this.isCounted(module, left.ref)
      const ends = wanted
        ? op === '<'
        : op === '>' || (counted && value > 0 && (op === '===' || op === '=='))
      if (ends) {
        return {
          value,
          label: held?.label ?? '',
          term,
          proven: counted && !mixed,
          cites: [...(held ? [this.constant(held.node)] : []), { module, range, role: 'condition' }]
        }
      }
    }
    return null
  }

  /** Whether the file that declares a variable or a member also gives it other values. */
  private isCounted(module: IndexedModule, ref: Reference | undefined): boolean {
    const found = this.reader.values.declaration(module, ref)
    if (found?.node.symbol == null) {
      return false
    }
    const { node, members } = found
    const { symbols, effects } = node.module.facts
    return (
      symbols[node.symbol!]!.reassigned === true ||
      effects.some(
        ({ kind, target }) =>
          kind === 'write' &&
          target?.to === 'symbol' &&
          target.symbol === node.symbol &&
          target.members.join('.') === members.join('.')
      )
    )
  }

  /** How long a call that waits or sets a timer takes. */
  delay({ module, symbol }: FlowNode, at: number): RetryPolicy['delay'] {
    const { calls, effects } = module.facts
    const call = calls[at]!
    const cite: Cited = { module, range: call.range, role: 'step' }
    const [literal] = call.numbers ?? []
    if (literal !== undefined) {
      return { kind: 'fixed', ms: literal, cites: [cite], proven: true }
    }
    for (const pass of module.links.calls[at]!.passes) {
      const target = module.target(pass)
      const held = this.reader.values.linked(target)
      if (held) {
        const { node, value } = held
        return { kind: 'fixed', ms: value, cites: [cite, this.constant(node)], proven: true }
      }
      const writes = effects.flatMap(({ kind, range }, index) => {
        const written = module.links.effects[index]
        return kind === 'write' && written !== null && written === pass ? [range] : []
      })
      for (const range of target.to === 'symbol' ? writes : []) {
        const cap = this.cap(module, (one) => encloses(range, one))
        if (cap) {
          return { kind: 'capped', ms: cap.value, cites: [...cap.cites, cite], proven: true }
        }
      }
    }
    const own = this.cap(module, (range, owner) => owner === symbol && encloses(call.range, range))
    if (own) {
      return { kind: 'capped', ms: own.value, cites: [...own.cites, cite], proven: true }
    }
    // The pause can be a variable of the function itself, which the index doesn't follow.
    const near = this.cap(module, (_range, owner) => owner === symbol)
    return near
      ? { kind: 'capped', ms: near.value, cites: [...near.cites, cite], proven: false }
      : { kind: 'computed', cites: [cite], proven: true }
  }

  /** The smallest number a `Math.min` holds a value to. */
  private cap(
    module: IndexedModule,
    accepts: (range: SourceRange, owner: number | null) => boolean
  ): { value: number; cites: Cited[] } | null {
    for (const [at, { range, owner, numbers = [] }] of module.facts.calls.entries()) {
      const { target, passes } = module.links.calls[at]!
      const callee = module.target(target)
      if (
        callee.to !== 'global' ||
        callee.members.join('.') !== 'Math.min' ||
        !accepts(range, owner)
      ) {
        continue
      }
      const cite: Cited = { module, range, role: 'step' }
      const held = passes.flatMap((pass) => this.reader.values.linked(module.target(pass)) ?? [])
      const found = [
        ...held.map(({ value, node }) => ({ value, cites: [this.constant(node), cite] })),
        ...numbers.map((value) => ({ value, cites: [cite] }))
      ].sort((a, b) => a.value - b.value)
      if (found[0]) {
        return found[0]
      }
    }
    return null
  }

  private constant({ module, symbol }: FlowNode): Cited {
    return { module, range: module.facts.symbols[symbol!]!.range, role: 'value' }
  }

  private terms(asked: readonly Asked[]): RetryTerm[] {
    const found = new Map<string, RetryTerm>()
    for (const { module, term } of asked) {
      const key = this.termKey(module, term)
      if (!found.has(key)) {
        found.set(key, { key, cite: { module, range: term.range, role: 'condition' } })
      }
    }
    return [...found.values()]
  }

  /** Every question a condition asks, looking into the predicates it calls. */
  private *asked(
    module: IndexedModule,
    owner: number | null,
    { terms, join }: Condition,
    holds: boolean | null,
    around = false,
    depth = 0
  ): Generator<Asked> {
    const mixed = around || join === 'mixed'
    // After `a || b` holds, or `a && b` fails, nobody knows which of the two decided it.
    const open = holds === null || (join === 'any' && holds) || (join === 'all' && !holds)
    for (const term of terms) {
      const wanted = open ? null : holds !== (term.negated === true)
      const { nodes, answers } =
        depth < MAX_PREDICATES ? this.predicate(module, owner, term) : { nodes: [], answers: false }
      const inside = nodes.flatMap((node) =>
        node.module.facts.exits.flatMap(({ owner: by, condition }) =>
          by === node.symbol && condition ? [{ node, condition }] : []
        )
      )
      for (const { node, condition } of inside) {
        const result = answers && wanted !== null ? wanted !== (condition.negated === true) : null
        yield* this.asked(node.module, node.symbol, condition, result, mixed, depth + 1)
      }
      if (inside.length === 0) {
        yield { module, term, wanted, mixed, range: term.range }
      }
    }
  }

  /** The function behind a term: one whose answer is the term, or a callback written in the call. */
  private predicate(
    module: IndexedModule,
    owner: number | null,
    { op, left, range }: Term
  ): { nodes: FlowNode[]; answers: boolean } {
    if (left.is !== 'call') {
      return { nodes: [], answers: false }
    }
    const called = this.reader.values.declaration(module, left.ref)
    if (called?.members.length === 0) {
      return { nodes: [called.node], answers: op === 'truthy' }
    }
    const inline = module.facts.calls.find(
      (call) => call.owner === owner && encloses(range, call.range) && call.callbacks.length > 0
    )
    return {
      nodes: (inline?.callbacks ?? []).map((symbol) => ({ module, symbol })),
      answers: false
    }
  }

  private termKey(module: IndexedModule, { op, left, right }: Term): string {
    const side = (operand: Term['right']) => {
      const view = operand && this.reader.values.view(module, operand)
      return view && 'label' in view && view.label !== undefined
        ? lastName(view.label)
        : JSON.stringify(view ?? null)
    }
    return `${side(left)} ${op} ${side(right)}`
  }
}
