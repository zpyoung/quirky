import { randomUUID } from 'node:crypto'
import type {
  Todo,
  TodoState,
  Workstream,
  WorkstreamActor
} from '../../shared/fork-workstreams/workstream-types'
import type { WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import { workstreamError } from './workstream-escalation-port'

export type TodoPatch = { text?: string; state?: TodoState; ownerSessionId?: string | null }

/** Adds a todo; null when one added by the same workflow step already exists. */
export function appendTodo(
  draft: Workstream,
  input: { text: string; by: WorkstreamActor; at: string; origin?: WorkflowOrigin | null }
): Todo | null {
  const stepKey = input.origin?.stepKey
  if (stepKey && draft.todos.some((entry) => entry.origin?.stepKey === stepKey)) {
    return null
  }
  const todo: Todo = {
    id: `todo_${randomUUID()}`,
    text: input.text,
    state: 'open',
    ownerSessionId: null,
    createdBy: input.by,
    createdAt: input.at,
    updatedAt: input.at,
    ...(input.origin ? { origin: input.origin } : {})
  }
  draft.todos.push(todo)
  return todo
}

export function patchTodo(draft: Workstream, todoId: string, patch: TodoPatch, at: string): Todo {
  const todo = draft.todos.find((entry) => entry.id === todoId)
  if (!todo) {
    throw workstreamError('todo_not_found', `No todo ${todoId} in this workstream.`)
  }
  if (patch.text !== undefined) {
    todo.text = patch.text.trim() || todo.text
  }
  if (patch.state !== undefined) {
    todo.state = patch.state
  }
  if (patch.ownerSessionId !== undefined) {
    todo.ownerSessionId = patch.ownerSessionId
  }
  todo.updatedAt = at
  return todo
}

/** The ids must be exactly the current todos, each once. */
export function reorderTodos(draft: Workstream, todoIds: readonly string[]): void {
  const current = new Set(draft.todos.map((todo) => todo.id))
  const exact =
    todoIds.length === current.size &&
    new Set(todoIds).size === current.size &&
    todoIds.every((todoId) => current.has(todoId))
  if (!exact) {
    throw workstreamError('todo_ids_mismatch', 'The ids must be exactly the current todos.')
  }
  const byId = new Map(draft.todos.map((todo) => [todo.id, todo]))
  draft.todos = todoIds.flatMap((todoId) => {
    const todo = byId.get(todoId)
    return todo ? [todo] : []
  })
}
