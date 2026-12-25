import type { ModuleFacts, SourceRange } from '../extraction/module-facts'
import { encloses } from '../behavior/source-ranges'
import type { IndexedModule } from '../flow/indexed-modules'

const CHAINS = ['then', 'catch', 'finally'] as const
const JOINS = ['all', 'allSettled', 'any', 'race'] as const

/** What the code around a call does with the promise it gives. */
export type PromiseUse =
  | { way: 'chained'; by: number; member: (typeof CHAINS)[number] }
  | { way: 'joined'; by: number; join: (typeof JOINS)[number] }
  | { way: 'handed_over'; by: number }
  | { way: 'awaited' | 'returned' | 'dropped' | 'kept' }

/** The method a call is chained with, when it is one every promise has. */
export function chainOf(module: IndexedModule, at: number): (typeof CHAINS)[number] | null {
  const { target } = module.facts.calls[at]!
  const [member, ...others] =
    target.to === 'dynamic' && target.reason === 'expression' ? target.members : []
  return others.length === 0 ? (CHAINS.find((one) => one === member) ?? null) : null
}

export function joinOf(module: IndexedModule, at: number): (typeof JOINS)[number] | null {
  const { target } = module.facts.calls[at]!
  const [root, member, ...others] = target.to === 'global' ? target.members : []
  return root === 'Promise' && others.length === 0
    ? (JOINS.find((one) => one === member) ?? null)
    : null
}

function sameStart(a: SourceRange, b: SourceRange): boolean {
  return a[0] === b[0] && a[1] === b[1]
}

/** Whether a `return` gives what a call gives, or what is made of it. */
export function isReturned({ exits, calls }: ModuleFacts, at: number): boolean {
  const { owner, range } = calls[at]!
  return exits.some(
    (exit) => exit.kind === 'return' && exit.owner === owner && encloses(exit.range, range)
  )
}

export function promiseUse(module: IndexedModule, at: number): PromiseUse {
  const { calls, effects, exits } = module.facts
  const { owner, range, sequence, dropped } = calls[at]!
  const around = <T extends { owner: number | null; range: SourceRange; sequence: number }>(
    rows: readonly T[]
  ) =>
    rows
      .flatMap((row, index) =>
        row.owner === owner && row.sequence > sequence && encloses(row.range, range)
          ? [{ ...row, index }]
          : []
      )
      // What is nested deeper is evaluated, and so recorded, first.
      .sort((a, b) => a.sequence - b.sequence)[0]
  const outer = around(calls)
  const wait = around(effects.filter(({ kind }) => kind === 'await'))
  const exit = around(exits.filter(({ kind }) => kind === 'return'))
  const next = Math.min(...[outer, wait, exit].map((one) => one?.sequence ?? Infinity))
  if (dropped) {
    return { way: 'dropped' }
  }
  if (outer?.sequence === next) {
    const by = outer.index
    if (sameStart(outer.range, range)) {
      const member = chainOf(module, by)
      return member ? { way: 'chained', by, member } : { way: 'kept' }
    }
    const join = joinOf(module, by)
    return join ? { way: 'joined', by, join } : { way: 'handed_over', by }
  }
  if (wait?.sequence === next) {
    return { way: 'awaited' }
  }
  // A promise inside a returned object isn't the promise of the function.
  return exit?.value?.is === 'call' ? { way: 'returned' } : { way: 'kept' }
}
