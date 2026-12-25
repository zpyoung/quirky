import type { SourceRange } from '../extraction/module-facts'
import { describe } from '../flow/flow-edge'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import type { LinkTarget } from '../resolution/module-links'
import type { Handling, Outcome } from './behavior-contract'
import type { NamedValues } from './named-values'
import { encloses, sameEnd } from './source-ranges'

export type StepCondition = {
  /** The same for the same question, whichever way it is asked, with the numbers it compares. */
  key: string
  kind: 'branch' | 'nullish' | 'case' | 'default' | 'loop' | 'catch'
  holds: boolean
  earlyExit: boolean
  guard: number | null
  range: SourceRange
}

export type Step = {
  kind: Exclude<Outcome['kind'], 'function'>
  /** For a reader. */
  name: string
  /** For a comparison: equal for steps that do the same in both sources. */
  key: string
  /** Position in the list of facts its kind comes from. */
  at: number
  sequence: number
  region: number | null
  range: SourceRange
  conditions: StepCondition[]
  /** The `catch` that takes what this step throws, and `null` when nothing in the function does. */
  caughtBy: number | null
  handling?: Handling
  /** Whether others can notice it: a package, a global, a message or a write to outer state. */
  outside: boolean
}

/** A step with what decides whether it runs, in one string. */
export type PlacedStep = Step & { place: string; branch: string }

export function placed(steps: readonly Step[]): PlacedStep[] {
  return steps.map((step) => {
    const innermost = step.conditions.findLast(({ earlyExit }) => !earlyExit)
    return {
      ...step,
      place: placeOf(step.conditions, step.caughtBy !== null),
      branch: innermost ? `${innermost.key} ${innermost.holds}` : ''
    }
  })
}

export function placeOf(conditions: readonly StepCondition[], caught: boolean): string {
  const keys = new Set(conditions.map(({ key, holds }) => `${key} ${holds}`))
  return [...[...keys].sort(), caught ? 'caught' : 'uncaught'].join('\n')
}

/** Names a declaration of one source the way the other source names it, when both have it. */
export type Translate = (path: string, symbol: string) => string

export const asWritten: Translate = (path, symbol) => `${path}#${symbol}`

/** What a call or a write is about, in a form both sources share. */
function targetKey(target: LinkTarget, label: string | undefined, translate: Translate): string {
  switch (target.to) {
    case 'symbol':
      return `symbol ${translate(target.path, target.symbol)}`
    case 'module':
    case 'file':
      return `file ${target.path}`
    case 'ambiguous':
      return `any ${target.candidates.map((one) => translate(one.path, one.symbol)).join(' ')}`
    case 'dynamic':
      // The variable a method is read from can be renamed without a change in what is called.
      return `value ${target.members.at(-1) ?? label ?? ''}`
    default:
      return `${target.to} ${describe(target) ?? ''}`
  }
}

function targetName(target: LinkTarget, label: string | undefined): string {
  return (
    (target.to === 'symbol' ? target.symbol : undefined) ??
    label ??
    (target.to === 'module' || target.to === 'file' ? target.path : describe(target)) ??
    'unknown'
  )
}

function inBranch(module: IndexedModule, region: number | null, wanted: number | null): boolean {
  for (let at = region; ; at = module.facts.regions[at]!.region) {
    if (at === wanted) {
      return true
    }
    if (at === null) {
      return false
    }
  }
}

/** Language built-ins that only compute. A call to one changes nothing anybody else can see. */
const PURE_GLOBALS: ReadonlySet<string> = new Set([
  'Array',
  'BigInt',
  'Boolean',
  'Error',
  'JSON',
  'Map',
  'Math',
  'Number',
  'Object',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'WeakMap',
  'WeakSet'
])

function leaves(target: LinkTarget): boolean {
  return (
    target.to === 'external' ||
    (target.to === 'global' && !PURE_GLOBALS.has(target.members[0] ?? ''))
  )
}

/** Reads what one function does, step by step, with everything each step depends on. */
export class FunctionSteps {
  private readonly keys = new Map<string, string>()

  constructor(private readonly values: NamedValues) {}

  /** Steps in the order they are evaluated. `translate` puts the names of one source into the other. */
  of({ module, symbol }: FlowNode, translate: Translate = asWritten): Step[] {
    const { facts, links } = module
    const own = <T extends { owner: number | null }>(rows: readonly T[]) =>
      rows.flatMap((row, at) => (row.owner === symbol ? [{ ...row, at }] : []))
    const exits = own(facts.exits).sort((a, b) => a.sequence - b.sequence)
    const effects = own(facts.effects)
    const waits = effects.filter(({ kind }) => kind === 'await')
    const calls = own(facts.calls)
    const place = (step: { region: number | null; sequence: number; range: SourceRange }) => ({
      sequence: step.sequence,
      region: step.region,
      range: step.range,
      conditions: this.conditions(module, step, exits),
      caughtBy: this.catcher(module, step.region)
    })
    const steps: Step[] = [
      ...calls.map((call): Step => {
        const target = module.target(links.calls[call.at]!.target)
        const sent = facts.handoffs.flatMap(({ call: sender, transport, role }, at) =>
          sender === call.at ? [`${transport} ${role} ${links.handoffs[at]!.names[0] ?? '?'}`] : []
        )
        const crosses = sent.length > 0
        return {
          ...place(call),
          at: call.at,
          kind: 'call',
          name: targetName(target, call.label),
          key: ['call', call.kind, targetKey(target, call.label, translate), ...sent].join(' '),
          handling: this.handling(call.range, waits, exits),
          outside: crosses || leaves(target)
        }
      }),
      ...effects
        // An awaited call is one step, and `handling` says that it is awaited.
        .filter(
          ({ kind, range }) => kind !== 'await' || !calls.some((call) => sameEnd(call.range, range))
        )
        .map((effect): Step => {
          const at = links.effects[effect.at]!
          const target = at === null ? null : module.target(at)
          const key = target ? targetKey(target, undefined, translate) : ''
          return {
            ...place(effect),
            at: effect.at,
            kind: effect.kind,
            name: target ? targetName(target, undefined) : effect.kind,
            key: `${effect.kind} ${key}`,
            outside: effect.kind === 'write' || effect.kind === 'delete'
          }
        }),
      ...exits.map((exit): Step => ({
        ...place(exit),
        at: exit.at,
        kind: exit.kind,
        name: exit.kind,
        key: `${exit.kind} ${exit.code ?? ''}`,
        outside: false
      }))
    ]
    return steps.sort((a, b) => a.sequence - b.sequence)
  }

  private handling(
    range: SourceRange,
    waits: readonly { range: SourceRange }[],
    exits: readonly { kind: string; range: SourceRange }[]
  ): Handling {
    if (waits.some((wait) => sameEnd(wait.range, range) && encloses(wait.range, range))) {
      return 'awaited'
    }
    if (waits.some((wait) => encloses(wait.range, range))) {
      return 'joined'
    }
    const [, , line, column] = range
    const ends = (exit: SourceRange) =>
      sameEnd(exit, range) || (exit[2] === line && exit[3] === column + 1)
    return exits.some(
      (exit) => exit.kind === 'return' && encloses(exit.range, range) && ends(exit.range)
    )
      ? 'returned'
      : 'detached'
  }

  /** The branches around a step, and what earlier exits say about the values that get this far. */
  private conditions(
    module: IndexedModule,
    { region, sequence }: { region: number | null; sequence: number },
    exits: readonly { region: number | null; sequence: number }[]
  ): StepCondition[] {
    const { regions } = module.facts
    const found = new Map<string, StepCondition>()
    const add = (condition: StepCondition | null) => {
      const key = condition && `${condition.key} ${condition.holds}`
      if (condition && key !== null && !found.has(key)) {
        found.set(key, condition)
      }
    }
    for (let at = region; at !== null; at = regions[at]!.region) {
      add(this.condition(module, at))
    }
    for (const exit of exits) {
      if (exit.sequence >= sequence) {
        break
      }
      const left = exit.region === null ? null : regions[exit.region]!
      const passed = left && exit.region !== null ? this.condition(module, exit.region) : null
      if (
        left &&
        passed &&
        ['true', 'false', 'case'].includes(left.kind) &&
        !inBranch(module, region, exit.region) &&
        inBranch(module, region, left.region)
      ) {
        add({ ...passed, holds: !passed.holds, earlyExit: true })
      }
    }
    return [...found.values()].toReversed()
  }

  private condition(module: IndexedModule, at: number): StepCondition | null {
    const { kind, guard, range } = module.facts.regions[at]!
    const asked = guard === null ? null : module.facts.guards[guard]!
    const base = { earlyExit: false, guard, range: asked?.range ?? range, holds: true }
    switch (kind) {
      case 'try':
      case 'finally':
        return null
      case 'catch':
        return { ...base, kind, key: 'catch' }
      case 'loop':
        return {
          ...base,
          kind,
          holds: asked?.condition.negated !== true,
          key: `loop ${this.guardKey(module, guard)}`
        }
      case 'default':
      case 'nullish':
        return { ...base, kind, key: `${kind} ${this.guardKey(module, guard)}` }
      case 'case':
        return { ...base, kind, key: this.guardKey(module, guard) }
      case 'true':
      case 'false':
        return {
          ...base,
          kind: 'branch',
          holds: (kind === 'true') !== (asked?.condition.negated === true),
          key: this.guardKey(module, guard)
        }
    }
  }

  /** The digest of a condition with the numbers its constants hold now. */
  private guardKey(module: IndexedModule, guard: number | null): string {
    if (guard === null) {
      return ''
    }
    const at = `${module.path} ${guard}`
    const known = this.keys.get(at)
    if (known !== undefined) {
      return known
    }
    const { digest, terms } = module.facts.guards[guard]!.condition
    const numbers = terms.flatMap(({ left, right }) =>
      [left, right].flatMap((one) => this.values.number(module, one)?.value ?? [])
    )
    const key = [digest, ...numbers].join(' ')
    this.keys.set(at, key)
    return key
  }

  private catcher(module: IndexedModule, region: number | null): number | null {
    const { regions } = module.facts
    for (let at = region; at !== null; at = regions[at]!.region) {
      const { kind, region: around, owner } = regions[at]!
      if (kind !== 'try') {
        continue
      }
      const next = regions.findIndex(
        (one, index) =>
          index > at! &&
          one.region === around &&
          one.owner === owner &&
          ['try', 'catch', 'finally'].includes(one.kind)
      )
      if (next !== -1 && regions[next]!.kind === 'catch') {
        return next
      }
    }
    return null
  }
}
