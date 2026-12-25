import type { IndexedModule } from '../flow/indexed-modules'
import type { Operand, Term } from '../extraction/module-facts'
import type { StepCondition } from './function-steps'
import type { HeldNumber, NamedValues } from './named-values'

/** A number a condition compares something with. `asks` is everything about the condition but that number. */
export type NumberBound = { asks: string; value: number; held: HeldNumber | null }

function written(operand: Operand | undefined): string | null {
  return operand && 'label' in operand ? operand.label : JSON.stringify(operand ?? null)
}

function isUnread({ left, right }: Term): boolean {
  return left.is === 'other' || right?.is === 'other'
}

export function numberBounds(
  module: IndexedModule,
  { guard, holds }: StepCondition,
  values: NamedValues
): NumberBound[] {
  if (guard === null) {
    return []
  }
  const { terms, join, digest, omitted } = module.facts.guards[guard]!.condition
  return terms.flatMap((term, at) => {
    const { op, negated, left, right } = term
    const held = right?.is === 'number' ? null : values.number(module, right)
    const value = right?.is === 'number' ? right.value : held?.value
    if (value === undefined || (left.is !== 'name' && left.is !== 'call')) {
      return []
    }
    const others = terms.filter((_one, index) => index !== at)
    const asks = [
      [holds, join, op, negated, left.label],
      others.map((one) => [one.op, one.negated, written(one.left), written(one.right)]),
      // Of a part nobody can read, only equal text says that it is the same.
      omitted || others.some(isUnread) ? digest : null
    ]
    return [{ asks: JSON.stringify(asks), value, held }]
  })
}
