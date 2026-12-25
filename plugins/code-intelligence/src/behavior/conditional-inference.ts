import type { ChangeKind, Inference } from './behavior-contract'
import type { Step } from './function-steps'

export function overlap(claim: 'calls_can_overlap' | 'later_steps_can_start_first'): Inference {
  return { claim, basis: 'conditional', assumptions: ['call_is_asynchronous'] }
}

/** What another condition can mean for the steps that depend on it now. */
export function reach(kind: ChangeKind, steps: readonly Step[]): Inference[] {
  const writes = steps.some((step) => step.kind === 'write' || step.kind === 'delete')
  const calls = steps.some((step) => step.kind === 'call')
  const assumptions: Inference['assumptions'] = ['condition_can_differ']
  return [
    ...(writes && kind !== 'guard_added'
      ? [{ claim: 'write_newly_reachable' as const, basis: 'conditional' as const, assumptions }]
      : []),
    ...(calls && kind !== 'guard_removed'
      ? [{ claim: 'call_can_be_skipped' as const, basis: 'conditional' as const, assumptions }]
      : [])
  ]
}
