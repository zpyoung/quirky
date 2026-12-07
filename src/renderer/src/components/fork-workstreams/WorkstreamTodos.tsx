import { useMemo, useRef, useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { Todo } from '../../../../shared/fork-workstreams/workstream-types'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'

/** The session a todo is assigned to, as the panel resolved it. */
export type WorkstreamTodoOwner = { label: string; waiting: boolean }

type WorkstreamTodosProps = {
  workstreamId: string
  todos: readonly Todo[]
  owners: ReadonlyMap<string, WorkstreamTodoOwner>
}

/**
 * Todos that wait on you because a decision waiting on you refers to them: the todos it names, or
 * for a worker's escalation that names none, that worker's in-progress todos. Settling the
 * decision removes the entry, since only waiting decisions count.
 */
export function waitingDecisionTodoIds(
  todos: readonly Todo[],
  decisions: readonly Decision[] | undefined
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const decision of decisions ?? []) {
    if (decision.state !== 'waiting-on-you') {
      continue
    }
    if (decision.refs.todoIds.length > 0) {
      decision.refs.todoIds.forEach((todoId) => ids.add(todoId))
      continue
    }
    const workerSessionId = decision.source.workerSessionId
    for (const todo of todos) {
      if (
        workerSessionId !== null &&
        todo.ownerSessionId === workerSessionId &&
        todo.state === 'in-progress'
      ) {
        ids.add(todo.id)
      }
    }
  }
  return ids
}

type TodoVisual = 'done' | 'waiting-on-you' | 'in-progress' | 'open'

function todoVisual(
  todo: Todo,
  owner: WorkstreamTodoOwner | undefined,
  waitingOnDecision: boolean
): TodoVisual {
  if (todo.state === 'done') {
    return 'done'
  }
  if (owner?.waiting || waitingOnDecision) {
    return 'waiting-on-you'
  }
  return todo.state === 'in-progress' ? 'in-progress' : 'open'
}

function stateLabel(visual: TodoVisual): string {
  switch (visual) {
    case 'done':
      return translate('components.fork-workstreams.panel.todoStateDone', 'done')
    case 'waiting-on-you':
      return translate('components.fork-workstreams.panel.todoStateWaiting', 'waiting on you')
    case 'in-progress':
      return translate('components.fork-workstreams.panel.todoStateInProgress', 'in progress')
    case 'open':
      return translate('components.fork-workstreams.panel.todoStateOpen', 'not started')
  }
}

function reportMutationFailure(error: unknown): void {
  toast.error(
    translate('components.fork-workstreams.panel.todoSaveFailed', 'Could not save todo'),
    {
      description: error instanceof Error ? error.message : undefined
    }
  )
}

function TodoRow({
  workstreamId,
  todo,
  owner,
  waitingOnDecision
}: {
  workstreamId: string
  todo: Todo
  owner: WorkstreamTodoOwner | undefined
  waitingOnDecision: boolean
}): React.JSX.Element {
  const runWorkstreamMutation = useAppStore((state) => state.runWorkstreamMutation)
  const visual = todoVisual(todo, owner, waitingOnDecision)
  const ownerLine = [owner?.label, stateLabel(visual)].filter(Boolean).join(' · ')
  const toggle = (): void => {
    runWorkstreamMutation(workstreamId, 'todoUpdate', {
      id: workstreamId,
      todoId: todo.id,
      state: todo.state === 'done' ? 'open' : 'done'
    }).catch(reportMutationFailure)
  }
  return (
    <li className="flex items-start gap-2 py-1.5">
      <button
        type="button"
        role="checkbox"
        aria-checked={todo.state === 'done'}
        aria-label={todo.text}
        data-todo-visual={visual}
        onClick={toggle}
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          visual === 'done' && 'border-agent-done bg-agent-done text-primary-foreground',
          visual === 'waiting-on-you' && 'border-agent-question',
          visual === 'in-progress' && 'border-agent-working',
          visual === 'open' && 'border-border'
        )}
      >
        {visual === 'done' ? <Check className="size-3" aria-hidden="true" /> : null}
      </button>
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'text-[12px] leading-snug text-foreground',
            visual === 'done' && 'text-muted-foreground line-through'
          )}
        >
          {todo.text}
        </div>
        <div
          className={cn(
            'truncate text-[11px] text-muted-foreground',
            visual === 'waiting-on-you' && 'text-agent-question-text'
          )}
        >
          {ownerLine}
        </div>
      </div>
    </li>
  )
}

function AddTodoRow({ workstreamId }: { workstreamId: string }): React.JSX.Element {
  const runWorkstreamMutation = useAppStore((state) => state.runWorkstreamMutation)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  // unmounting the focused input can fire blur after Enter already settled it
  const settled = useRef(true)

  const open = (): void => {
    settled.current = false
    setEditing(true)
  }
  const close = (): void => {
    settled.current = true
    setEditing(false)
    setText('')
  }
  const submit = (): void => {
    if (settled.current) {
      return
    }
    const trimmed = text.trim()
    if (trimmed) {
      runWorkstreamMutation(workstreamId, 'todoAdd', { id: workstreamId, text: trimmed }).catch(
        reportMutationFailure
      )
    }
    close()
  }

  if (!editing) {
    return (
      <button
        type="button"
        onClick={open}
        className="mt-1 flex w-full items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Plus className="size-3" aria-hidden="true" />
        {translate('components.fork-workstreams.panel.addTodo', 'Add a todo for the orchestrator…')}
      </button>
    )
  }
  return (
    <Input
      autoFocus
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={submit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          close()
        }
      }}
      aria-label={translate('components.fork-workstreams.panel.addTodoLabel', 'New todo')}
      placeholder={translate(
        'components.fork-workstreams.panel.addTodoPlaceholder',
        'Add a todo for the orchestrator…'
      )}
      className="mt-1"
    />
  )
}

/** The workstream's todo checklist with its progress bar and an inline add row. */
export function WorkstreamTodos({
  workstreamId,
  todos,
  owners
}: WorkstreamTodosProps): React.JSX.Element {
  const decisions = useAppStore((state) => state.workstreamsById[workstreamId]?.decisions)
  const waitingTodoIds = useMemo(() => waitingDecisionTodoIds(todos, decisions), [todos, decisions])
  const doneCount = todos.filter((todo) => todo.state === 'done').length
  const percent = todos.length === 0 ? 0 : (doneCount / todos.length) * 100
  return (
    <section
      className="border-b border-border px-3 py-3"
      aria-label={translate('components.fork-workstreams.panel.todos', 'Todos')}
    >
      <div className="flex items-baseline gap-2">
        <h3 className="text-[12px] font-semibold text-foreground">
          {translate('components.fork-workstreams.panel.todos', 'Todos')}
        </h3>
        <span className="text-[11px] text-muted-foreground">
          {translate('components.fork-workstreams.panel.todosCount', '{{done}} of {{total}}', {
            done: doneCount,
            total: todos.length
          })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={todos.length}
        aria-valuenow={doneCount}
        aria-label={translate('components.fork-workstreams.panel.todosProgress', 'Todo progress')}
        className="mt-2 h-1 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full bg-agent-done" style={{ width: `${percent}%` }} />
      </div>
      <ul className="mt-1.5">
        {todos.map((todo) => (
          <TodoRow
            key={todo.id}
            workstreamId={workstreamId}
            todo={todo}
            owner={todo.ownerSessionId ? owners.get(todo.ownerSessionId) : undefined}
            waitingOnDecision={waitingTodoIds.has(todo.id)}
          />
        ))}
      </ul>
      <AddTodoRow workstreamId={workstreamId} />
    </section>
  )
}
