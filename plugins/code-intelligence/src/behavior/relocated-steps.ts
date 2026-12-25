import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import type { Outcome, SideName } from './behavior-contract'
import { siteOfStep, unknownsOf, type FoundChange, type FoundSide } from './found-change'
import type { FunctionPair } from './function-matching'
import { placed, placeOf, type PlacedStep, type Step } from './function-steps'

function sideOf(
  node: FlowNode,
  steps: readonly Step[],
  call?: { module: IndexedModule; step: Step }
): FoundSide {
  const { module } = node
  return {
    node,
    conditions: [
      ...(call
        ? call.step.conditions.map((condition) => ({ module: call.module, condition }))
        : []),
      ...(steps[0]?.conditions ?? []).map((condition) => ({ module, condition }))
    ],
    cites: [
      ...steps.map(({ range }) => ({ module, range, role: 'step' as const })),
      ...(call ? [{ module: call.module, range: call.step.range, role: 'step' as const }] : [])
    ]
  }
}

/**
 * Finds the steps one version writes out and the other one has in a function it calls. `gone` are
 * the written ones, `calls` the steps of the version that may call for them. Both lose what is found.
 */
export function relocatedSteps(
  pair: FunctionPair,
  written: SideName,
  gone: Set<PlacedStep>,
  calls: Set<PlacedStep>,
  stepsOf: (node: FlowNode) => Step[]
) {
  const other = written === 'before' ? 'after' : 'before'
  const targetOf = (module: IndexedModule, { kind, at }: Step) => {
    const target = kind === 'call' ? module.target(module.links.calls[at]!.target) : null
    return target?.to === 'symbol' ? `${target.path}#${target.symbol}` : null
  }
  return (lone: ReadonlyMap<string, FlowNode>): FoundChange[] =>
    [...calls].flatMap((call) => {
      const node = lone.get(targetOf(pair[other].module, call) ?? '')
      if (!node) {
        return []
      }
      const found = placed(stepsOf(node)).flatMap((step) => {
        const twin = [...gone].find(({ key, kind }) => key === step.key && kind !== 'return')
        return twin && gone.delete(twin) ? [{ twin, step }] : []
      })
      if (found.length === 0) {
        return []
      }
      calls.delete(call)
      const twins = found.map(({ twin }) => twin)
      const steps = found.map(({ step }) => step)
      const sides = {
        [written]: sideOf(pair[written], twins),
        [other]: sideOf(node, steps, { module: pair[other].module, step: call })
      }
      const outcomes = found.map(({ twin, step }): Outcome => {
        const place = placeOf(
          [...call.conditions, ...step.conditions],
          call.caughtBy !== null || step.caughtBy !== null
        )
        return {
          kind: step.kind,
          name: step.name,
          // Another condition on the way decides whether it runs, so it did more than move.
          change: place === twin.place ? 'moved' : 'conditional',
          [written]: siteOfStep(pair[written].module, twin),
          [other]: siteOfStep(node.module, step)
        }
      })
      return [
        {
          kind: 'step_moved' as const,
          basis: pair.basis,
          before: sides.before ?? null,
          after: sides.after ?? null,
          outcomes,
          outside: twins.some((step) => step.outside),
          inferred: [],
          unknowns: unknownsOf(written, pair[written].module, twins)
        }
      ]
    })
}
