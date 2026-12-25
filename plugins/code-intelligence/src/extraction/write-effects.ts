import type * as t from '@babel/types'
import type { ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame } from './fact-recorder'
import type { EffectFact, Reference } from './module-facts'
import { withoutAssertions } from './syntax-node'

/** Records what code changes outside itself, and which declarations stop being the only value. */
export class WriteEffects {
  constructor(
    private readonly recorder: FactRecorder,
    private readonly reader: ExpressionReader
  ) {}

  write(target: t.Node, node: t.Node, frame: Frame): void {
    const left = withoutAssertions(target)
    switch (left.type) {
      case 'Identifier': {
        const found = frame.scope.find(left.name)
        const bound = found?.binding.target
        if (bound?.to === 'symbol' && bound.members.length === 0) {
          this.recorder.facts.symbols[bound.symbol]!.reassigned = true
        }
        // A function's own variables end with it, so only outer ones are an effect.
        if (found?.run !== frame.scope.run) {
          this.effect('write', this.reader.read(left, frame), node, frame)
        }
        return
      }
      case 'MemberExpression': {
        const reference = this.reader.read(left, frame)
        this.markReassigned(reference)
        this.effect('write', reference, node, frame)
        return
      }
      case 'ObjectPattern':
        for (const property of left.properties) {
          this.write(
            property.type === 'RestElement' ? property.argument : property.value,
            node,
            frame
          )
        }
        return
      case 'ArrayPattern':
        for (const element of left.elements) {
          if (element) {
            this.write(element, node, frame)
          }
        }
        return
      case 'AssignmentPattern':
        this.write(left.left, node, frame)
        return
      case 'RestElement':
        this.write(left.argument, node, frame)
        break
      default:
    }
  }

  /** `api.save = other` leaves the declared `save` as only one of the values it can have. */
  private markReassigned(target: Reference): void {
    if (target.to !== 'symbol') {
      return
    }
    const { symbols } = this.recorder.facts
    let at = target.symbol
    for (const name of target.members) {
      const next = symbols.findIndex(({ parent, member }) => parent === at && member === name)
      if (next === -1) {
        return
      }
      at = next
    }
    if (target.members.length > 0) {
      symbols[at]!.reassigned = true
    }
  }

  effect(kind: EffectFact['kind'], target: Reference | null, node: t.Node, frame: Frame): void {
    this.recorder.facts.effects.push({ ...this.recorder.step(frame, node), kind, target })
  }
}
