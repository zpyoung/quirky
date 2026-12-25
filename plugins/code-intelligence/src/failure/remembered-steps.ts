import { FunctionSteps, asWritten, type Step } from '../behavior/function-steps'
import { nodeKey, type FlowNode } from '../flow/indexed-modules'

/** Reads each function once, however many failures pass through it. */
export class RememberedSteps extends FunctionSteps {
  private readonly known = new Map<string, Step[]>()

  override of(node: FlowNode, translate = asWritten): Step[] {
    if (translate !== asWritten) {
      return super.of(node, translate)
    }
    const key = nodeKey(node)
    const steps = this.known.get(key) ?? super.of(node)
    this.known.set(key, steps)
    return steps
  }
}
