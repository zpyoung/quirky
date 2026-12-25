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

function isEveryday(target: LinkTarget): boolean {
  return target.to === 'dynamic' && EVERYDAY_METHODS.has(target.members.at(-1) ?? '')
}

/** Whether a call runs a function for each of several values, such as `items.forEach(save)`. */
export function iterates(module: IndexedModule, at: number): boolean {
  const { target, passes } = module.links.calls[at]!
  return (
    isEveryday(module.target(target)) &&
    passes.length + module.facts.calls[at]!.callbacks.length > 0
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
    return !isEveryday(target) || iterates(module, step.at)
  }
  return target.to === 'global' ? step.outside : true
}

/** Whether running a step twice, or after the failure, can matter to someone outside this code. */
export function hasEffect(module: IndexedModule, step: Step): boolean {
  if (step.kind !== 'call' || step.outside) {
    return step.kind !== 'return' && step.kind !== 'throw'
  }
  const { to } = module.target(module.links.calls[step.at]!.target)
  return to === 'dynamic' || to === 'ambiguous' || to === 'unresolved'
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
