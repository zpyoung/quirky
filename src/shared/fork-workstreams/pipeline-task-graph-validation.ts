import type { TaskSpec } from './pipeline-stage-kinds-types'

export type TaskGraphValidationIssue = {
  taskId?: string
  code:
    | 'missing_field'
    | 'unknown_member'
    | 'cycle'
    | 'unknown_dependency'
    | 'duplicate_task_id'
    | 'empty_graph'
  message: string
}

function isBlank(value: string): boolean {
  return value.trim() === ''
}

function missingFields(task: TaskSpec): string[] {
  const missing: string[] = []
  if (isBlank(task.id)) {
    missing.push('id')
  }
  if (isBlank(task.title)) {
    missing.push('title')
  }
  if (isBlank(task.contract)) {
    missing.push('contract')
  }
  if (task.acceptance.filter((command) => !isBlank(command)).length === 0) {
    missing.push('acceptance')
  }
  if (task.scopeFiles.filter((file) => !isBlank(file)).length === 0) {
    missing.push('scopeFiles')
  }
  if (isBlank(task.memberKey)) {
    missing.push('memberKey')
  }
  return missing
}

function findCycle(tasks: TaskSpec[]): string[] | null {
  const edges = new Map<string, string[]>()
  for (const task of tasks) {
    edges.set(task.id, [...task.dependsOn, ...task.orderAfter])
  }
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []

  const visit = (id: string): string[] | null => {
    state.set(id, 'visiting')
    stack.push(id)
    for (const next of edges.get(id) ?? []) {
      if (!edges.has(next)) {
        continue
      }
      const nextState = state.get(next)
      if (nextState === 'visiting') {
        return stack.slice(stack.indexOf(next))
      }
      if (nextState === undefined) {
        const found = visit(next)
        if (found) {
          return found
        }
      }
    }
    stack.pop()
    state.set(id, 'done')
    return null
  }

  for (const task of tasks) {
    if (!state.has(task.id)) {
      const found = visit(task.id)
      if (found) {
        return found
      }
    }
  }
  return null
}

/**
 * Checks a submitted task graph. Returns issues ordered by task position, then rule order, with
 * any cycle last; an empty array means the graph is acceptable.
 */
export function validateTaskGraph(
  tasks: TaskSpec[],
  memberKeys: readonly string[]
): TaskGraphValidationIssue[] {
  if (tasks.length === 0) {
    return [{ code: 'empty_graph', message: 'Task graph must contain at least one task.' }]
  }
  const issues: TaskGraphValidationIssue[] = []
  const ids = new Set(tasks.map((task) => task.id))
  const seen = new Set<string>()

  for (const [index, task] of tasks.entries()) {
    const idBlank = isBlank(task.id)
    if (!idBlank && seen.has(task.id)) {
      issues.push({
        taskId: task.id,
        code: 'duplicate_task_id',
        message: `Duplicate task id "${task.id}".`
      })
    }
    seen.add(task.id)

    const missing = missingFields(task)
    if (missing.length > 0) {
      issues.push({
        ...(idBlank ? {} : { taskId: task.id }),
        code: 'missing_field',
        message: `Task ${idBlank ? `at index ${index}` : `"${task.id}"`} is missing: ${missing.join(', ')}.`
      })
    }

    if (!isBlank(task.memberKey) && !memberKeys.includes(task.memberKey)) {
      issues.push({
        taskId: task.id,
        code: 'unknown_member',
        message: `Task "${task.id}" names unknown member "${task.memberKey}".`
      })
    }

    for (const [field, refs] of [
      ['dependsOn', task.dependsOn],
      ['orderAfter', task.orderAfter]
    ] as const) {
      for (const ref of refs) {
        if (!ids.has(ref)) {
          issues.push({
            taskId: task.id,
            code: 'unknown_dependency',
            message: `Task "${task.id}" ${field} references unknown task "${ref}".`
          })
        }
      }
    }
  }

  const cycle = findCycle(tasks)
  if (cycle) {
    issues.push({
      taskId: cycle[0],
      code: 'cycle',
      message: `Dependency cycle: ${[...cycle, cycle[0]].join(' -> ')}.`
    })
  }
  return issues
}
