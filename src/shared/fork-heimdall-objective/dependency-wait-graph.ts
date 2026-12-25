import type { ObjectiveDependencyProblem } from './dependency-wait-types'

export type DependencyGraphTask = { taskKey: string; deps: readonly string[]; finished: boolean }
/** `taskKey` cannot continue before `providerTaskKey` has been applied. */
export type DependencyEdge = { taskKey: string; providerTaskKey: string }

/**
 * Whether a task may wait for a provider. Follows declared dependencies and the waits already
 * accepted together, because either alone can hide a cycle. A finished task waits for nothing.
 */
export function dependencyRequestProblem(
  tasks: readonly DependencyGraphTask[],
  accepted: readonly DependencyEdge[],
  { taskKey, providerTaskKey }: DependencyEdge
): Extract<ObjectiveDependencyProblem, 'provider-removed' | 'dependency-cycle'> | null {
  const byKey = new Map(tasks.map((task) => [task.taskKey, task]))
  if (!byKey.has(providerTaskKey)) {
    return 'provider-removed'
  }
  const pending = [providerTaskKey]
  const seen = new Set<string>()
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const task = byKey.get(next)
    if (!task || task.finished || seen.has(next)) {
      continue
    }
    if (next === taskKey) {
      return 'dependency-cycle'
    }
    seen.add(next)
    pending.push(
      ...task.deps,
      ...accepted.filter((edge) => edge.taskKey === next).map((edge) => edge.providerTaskKey)
    )
  }
  return null
}
