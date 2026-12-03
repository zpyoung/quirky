import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { translate } from '@/i18n/i18n'
import type { Todo } from '../../../../../shared/fork-workstreams/workstream-types'
import { WorkstreamTodos, type WorkstreamTodoOwner } from '../WorkstreamTodos'

/** Todos with the shared checklist, under an overall completion bar. */
export function ProgressCard({
  workstreamId,
  todos,
  owners
}: {
  workstreamId: string
  todos: readonly Todo[]
  owners: ReadonlyMap<string, WorkstreamTodoOwner>
}): React.JSX.Element {
  const done = todos.filter((todo) => todo.state === 'done').length
  const percent = todos.length === 0 ? 0 : Math.round((done / todos.length) * 100)
  return (
    <Card data-testid="progress-card">
      <CardHeader>
        <CardTitle>
          {translate('components.fork-workstreams.dashboard.progressTitle', 'Progress')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Progress
          value={percent}
          aria-label={translate(
            'components.fork-workstreams.dashboard.progressLabel',
            'Todos done'
          )}
        />
        <WorkstreamTodos workstreamId={workstreamId} todos={todos} owners={owners} />
      </CardContent>
    </Card>
  )
}
