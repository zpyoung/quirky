import type { Condition, SourceRange, Term } from '../extraction/module-facts'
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
export type RetryTerm = { key: string; cite: Cited }

/** A function that sets a timer which can lead back to it. */
export type RetryPolicy = {
  node: FlowNode
  timer: Cited
  conditions: { module: IndexedModule; condition: StepCondition }[]
  limit: { value: number; label: string; cites: Cited[]; guard: string } | null
  delay: NonNullable<ObservedSide['delay']> & { cites: Cited[]; proven: boolean }
  terms: RetryTerm[]
  /** Set when a call on the way back was matched by the name of a method alone. */
  byName: boolean
}

type Way = { node: FlowNode; up: Way | null; byName: boolean; through: number | null }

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
      const links = module.links.calls[at]!
      if (handedOver(module.target(links.target)) !== 'queued') {
        return []
      }
      const node = { module, symbol: call.owner }
      const starts = [
        ...call.callbacks.map((symbol): FlowNode => ({ module, symbol })),
        ...links.passes.flatMap((pass) => {
          const target = module.target(pass)
          const passed = target.to === 'symbol' ? this.modules.node(target) : null
          return passed ? [passed] : []
        })
      ]
      const way = call.owner === null ? null : this.wayBack(starts, node)
      return way ? [this.policy(node, at, way)] : []
    })
  }

  /** The calls that lead from a callback to a function, or null when none were found. */
  private wayBack(starts: readonly FlowNode[], goal: FlowNode): Way | null {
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
        if (!seen.has(key) && queue.length < MAX_VISITS) {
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
    const ways: Way[] = []
    for (let way: Way | null = last; way; way = way.up) {
      ways.unshift(way)
    }
    const along = ways.flatMap(({ up, through }) => {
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
    const all = [...conditions, ...along]
    const limit = this.limit(all)
    return {
      node,
      timer: { module, range, role: 'step' },
      conditions: all,
      limit,
      delay: this.delay(node, at),
      terms: this.terms(
        all.filter(({ module: one, condition }) => limitKey(one, condition) !== limit?.guard)
      ),
      byName: ways.some((way) => way.byName)
    }
  }

  /** A condition that compares a number with a variable the code counts up. */
  private limit(
    conditions: readonly { module: IndexedModule; condition: StepCondition }[]
  ): RetryPolicy['limit'] {
    const { values } = this.reader
    for (const { module, condition } of conditions) {
      const { terms = [] } =
        condition.guard === null ? {} : module.facts.guards[condition.guard]!.condition
      for (const { op, left, right } of terms) {
        const number =
          right?.is === 'number'
            ? { value: right.value, node: null, label: '' }
            : values.number(module, right)
        const counter = left.is === 'name' ? values.declaration(module, left.ref) : null
        const counts =
          counter?.node.symbol != null &&
          counter.node.module.facts.symbols[counter.node.symbol]!.reassigned
        if (number && counts && ['<', '>', '==='].includes(op)) {
          const { value, node, label } = number
          const constant: Cited[] =
            node?.symbol == null
              ? []
              : [
                  {
                    module: node.module,
                    range: node.module.facts.symbols[node.symbol]!.range,
                    role: 'value'
                  }
                ]
          return {
            value,
            label,
            guard: limitKey(module, condition),
            cites: [...constant, { module, range: condition.range, role: 'condition' }]
          }
        }
      }
    }
    return null
  }

  private delay({ module, symbol }: FlowNode, at: number): RetryPolicy['delay'] {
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

  /** Every question the conditions ask, looking into the predicates they call. */
  private terms(
    conditions: readonly { module: IndexedModule; condition: StepCondition }[]
  ): RetryTerm[] {
    const found = new Map<string, RetryTerm>()
    for (const { module, condition } of conditions) {
      if (condition.guard !== null) {
        const asked = module.facts.guards[condition.guard]!
        this.asked(module, asked.owner, asked.condition, 0, found)
      }
    }
    return [...found.values()]
  }

  private asked(
    module: IndexedModule,
    owner: number | null,
    { terms }: Condition,
    depth: number,
    found: Map<string, RetryTerm>
  ): void {
    for (const term of terms) {
      const inside = depth < MAX_PREDICATES ? this.predicate(module, owner, term) : []
      for (const { node, condition } of inside) {
        this.asked(node.module, node.symbol, condition, depth + 1, found)
      }
      if (inside.length === 0) {
        const key = this.termKey(module, term)
        if (!found.has(key)) {
          found.set(key, { key, cite: { module, range: term.range, role: 'condition' } })
        }
      }
    }
  }

  /** What the function behind a term asks: one it calls, or a callback written in the call. */
  private predicate(
    module: IndexedModule,
    owner: number | null,
    { left, range }: Term
  ): { node: FlowNode; condition: Condition }[] {
    if (left.is !== 'call') {
      return []
    }
    const called = this.reader.values.declaration(module, left.ref)
    const inline = module.facts.calls.find(
      (call) => call.owner === owner && encloses(range, call.range) && call.callbacks.length > 0
    )
    const nodes: FlowNode[] =
      called?.members.length === 0
        ? [called.node]
        : (inline?.callbacks ?? []).map((symbol) => ({ module, symbol }))
    return nodes.flatMap((node) =>
      node.module.facts.exits.flatMap((exit) =>
        exit.owner === node.symbol && exit.condition ? [{ node, condition: exit.condition }] : []
      )
    )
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

function limitKey({ path }: IndexedModule, { guard }: StepCondition): string {
  return `${path} ${guard}`
}
