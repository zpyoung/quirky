import type {
  BehaviorChange,
  BehaviorPlace
} from '../../../../shared/behavior-review/behavior-review'

export type CapabilityGroup = { capability: BehaviorPlace; changes: BehaviorChange[] }

/** Changes by the code they affect, starting with the code that the first change is in. */
export function groupByCapability(changes: readonly BehaviorChange[]): CapabilityGroup[] {
  const groups = new Map<string, CapabilityGroup>()
  for (const change of changes) {
    const { path, symbol } = change.capability
    const key = JSON.stringify([path, symbol])
    const group = groups.get(key) ?? { capability: change.capability, changes: [] }
    group.changes.push(change)
    groups.set(key, group)
  }
  return [...groups.values()]
}
