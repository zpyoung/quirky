import type { Step } from '../behavior/function-steps'
import { encloses } from '../behavior/source-ranges'
import { handedOver } from '../flow/flow-edge'
import type { IndexedModule } from '../flow/indexed-modules'
import type { LinkTarget } from '../resolution/module-links'
import { chainOf, joinOf } from './promise-use'

/** Methods of arrays, maps, strings and dates. A call to one by name alone says nothing about effects. */
const EVERYDAY_METHODS: ReadonlySet<string> = new Set(
  (
    'at concat endsWith entries every filter find findIndex findLast flat flatMap forEach has ' +
    'includes indexOf join keys map match pop push reduce replace replaceAll reverse shift slice ' +
    'some sort splice split startsWith test toISOString toLowerCase toSorted toString toUpperCase ' +
    'trim unshift values'
  ).split(' ')
)

export function makesPromise(module: IndexedModule, at: number): boolean {
  const target = module.target(module.links.calls[at]!.target)
  return (
    module.facts.calls[at]!.kind === 'new' &&
    target.to === 'global' &&
    target.members.join('.') === 'Promise'
  )
}

function isEveryday(target: LinkTarget): boolean {
  return target.to === 'dynamic' && EVERYDAY_METHODS.has(target.members.at(-1) ?? '')
}

/** Whether a call that says nothing itself runs functions at once, such as `items.forEach(save)`. */
export function runsCallbacks(module: IndexedModule, at: number): boolean {
  const { target, passes } = module.links.calls[at]!
  return (
    makesPromise(module, at) ||
    (isEveryday(module.target(target)) &&
      passes.length + module.facts.calls[at]!.callbacks.length > 0)
  )
}

export type ListedStep = Step & { kind: 'call' | 'write' | 'delete' }

/** Whether a step does something a reader of an outage cares about, and not only computes. */
export function isListed(module: IndexedModule, step: Step): step is ListedStep {
  if (step.kind !== 'call') {
    return step.kind === 'write' || step.kind === 'delete'
  }
  const { kind, owner, range } = module.facts.calls[step.at]!
  const target = module.target(module.links.calls[step.at]!.target)
  if (kind === 'jsx' || chainOf(module, step.at) || joinOf(module, step.at)) {
    return false
  }
  // `throw new Problem()` is part of the throw.
  if (
    kind === 'new' &&
    module.facts.exits.some(
      (exit) => exit.kind === 'throw' && exit.owner === owner && encloses(exit.range, range)
    )
  ) {
    return false
  }
  if (target.to === 'dynamic') {
    return !isEveryday(target) || runsCallbacks(module, step.at)
  }
  return target.to === 'global' ? step.outside : true
}

/** A method nobody can place that says by its name that it only reads. */
const READS = /^(?:get|has|is)(?:[A-Z]|$)/

/** Whether running a step twice, or after the failure, can matter to someone outside this code. */
export function hasEffect(module: IndexedModule, step: Step): boolean {
  if (step.kind !== 'call' || step.outside) {
    return step.kind !== 'return' && step.kind !== 'throw'
  }
  const target = module.target(module.links.calls[step.at]!.target)
  return target.to === 'dynamic'
    ? !READS.test(target.members.at(-1) ?? '')
    : target.to === 'ambiguous' || target.to === 'unresolved'
}

/** Whether a call asks for work that someone else would do twice when it is asked twice. */
export function asksForWork(module: IndexedModule, step: Step): boolean {
  if (step.kind !== 'call' || !hasEffect(module, step)) {
    return false
  }
  const target = module.target(module.links.calls[step.at]!.target)
  const member = 'members' in target ? (target.members.at(-1) ?? '') : ''
  // Setting a value again gives the same value.
  return target.to === 'global' ? member === 'fetch' : member !== 'set'
}

const CANCELS: ReadonlyMap<string, 'work' | 'timers'> = new Map([
  ['abort', 'work'],
  ['cancel', 'work'],
  ['clearTimeout', 'timers'],
  ['clearInterval', 'timers']
])

/** What a call stops, going by its name. */
export function cancels(module: IndexedModule, { kind, at }: Step): 'work' | 'timers' | null {
  const { target } = kind === 'call' ? module.facts.calls[at]! : {}
  return CANCELS.get(target?.members.at(-1) ?? '') ?? null
}

/** Whether a call hands a function to a timer. */
export function isTimer(module: IndexedModule, { kind, at }: Pick<Step, 'kind' | 'at'>): boolean {
  return kind === 'call' && handedOver(module.target(module.links.calls[at]!.target)) === 'queued'
}
