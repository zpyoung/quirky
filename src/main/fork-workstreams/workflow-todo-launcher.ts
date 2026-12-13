import type { Todo, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { StepResource } from '../../shared/issues/workflows/workflow-run-types'
import type {
  FoundWork,
  LaunchResult,
  StartWorkLauncher,
  WorkStatus
} from '../issues/workflows/workflow-launch-ports'
import { refused } from './workflow-launch-outcomes'
import type { WorkstreamService } from './workstream-service'

type TodoResource = Extract<StepResource, { kind: 'todo' }>

function resourceOf(workstream: Workstream, todo: Todo): TodoResource {
  return { kind: 'todo', workstreamId: workstream.id, todoId: todo.id, label: todo.text }
}

function statusOf(workstream: Workstream, todo: Todo | undefined): WorkStatus {
  if (todo?.state === 'done') {
    return { state: 'done', prUrl: null }
  }
  if (workstream.archivedAt !== null) {
    return { state: 'failed', reason: 'the workstream was archived' }
  }
  return todo ? { state: 'running', attention: null } : { state: 'gone' }
}

/**
 * Adds the issue to an existing workstream's todos. The todo carries the step key, so a second
 * add from the same step returns the first todo; there is no way to remove one, so the only way
 * the work fails is by the workstream being archived.
 */
export function createTodoLauncher(service: WorkstreamService): StartWorkLauncher {
  return {
    async find(stepKey): Promise<FoundWork> {
      try {
        const found = service.workflow.findTodoByOrigin(stepKey)
        if (!found) {
          return { state: 'none' }
        }
        const { workstream, todo } = found
        const resource = resourceOf(workstream, todo)
        const attempt = todo.origin?.attempt ?? 1
        const status = statusOf(workstream, todo)
        return status.state === 'running'
          ? { state: 'live', resource, attempt }
          : { state: 'ended', resource, attempt, status }
      } catch (error) {
        return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
      }
    },

    async launch(plan, origin, issue) {
      const id = plan.workstreamId
      let workstream: Workstream | null = null
      try {
        workstream = id ? service.get(id).workstream : null
      } catch {
        workstream = null
      }
      if (!id || !workstream) {
        return refused('workstream_unavailable', 'The workstream is not available')
      }
      if (workstream.archivedAt !== null) {
        return refused('workstream_archived', `${workstream.name} is archived`)
      }
      const earlier = service.workflow.findTodoByOrigin(origin.stepKey)
      if (earlier && (earlier.todo.origin?.attempt ?? 1) < origin.attempt) {
        const stepKey = origin.stepKey
        const updated = await service.mutate(id, (draft) => {
          const todo = draft.todos.find((entry) => entry.origin?.stepKey === stepKey)
          if (todo?.origin) {
            todo.state = 'open'
            todo.origin.attempt = origin.attempt
          }
        })
        const todo = updated.todos.find((entry) => entry.origin?.stepKey === stepKey)
        if (todo) {
          return { status: 'started', resource: resourceOf(updated, todo) }
        }
      }
      const updated = await service.addTodo(id, {
        text: `${issue.id} ${issue.title}`,
        by: 'user',
        origin
      })
      const todo = updated.todos.find((entry) => entry.origin?.stepKey === origin.stepKey)
      if (!todo) {
        throw new Error('The todo was not recorded.')
      }
      return { status: 'started', resource: resourceOf(updated, todo) }
    },

    resume(resource) {
      return Promise.resolve<LaunchResult>({ status: 'started', resource })
    },

    status(resource) {
      if (resource.kind !== 'todo') {
        return Promise.resolve<WorkStatus>({ state: 'gone' })
      }
      try {
        const { workstream } = service.get(resource.workstreamId)
        return Promise.resolve(
          statusOf(
            workstream,
            workstream.todos.find((entry) => entry.id === resource.todoId)
          )
        )
      } catch {
        return Promise.resolve<WorkStatus>({ state: 'gone' })
      }
    },

    describe(resource) {
      return {
        label: resource.label,
        stop: { kind: 'todo', id: resource.kind === 'todo' ? resource.todoId : '' }
      }
    }
  }
}
