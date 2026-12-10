import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { cn } from '@/lib/utils'
import { TaskPageSourceBar } from './SourceBar'
import { AlertCircle } from 'lucide-react'
import { TaskPageGitHubModeControls } from './github/ModeControls'
import { TaskPageProviderFilters } from './ProviderFilters'
import { RailPageHeader, RailPageNotice, RailPageToolbar } from '@/components/rail-page/RailPage'
import { useRailPageMode } from '@/components/rail-page/rail-page-mode'
import { translate } from '@/i18n/i18n'
export function TaskPageListChrome({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const { taskSourceAvailabilityNotice, taskPageListChromeHidden } = model
  const railPage = useRailPageMode()
  const notice = taskSourceAvailabilityNotice ? (
    <div
      role="status"
      className="flex max-w-3xl items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
      title={taskSourceAvailabilityNotice.title}
    >
      <AlertCircle className="size-3.5 flex-none" />
      <span className="min-w-0 truncate">{taskSourceAvailabilityNotice.label}</span>
    </div>
  ) : null
  if (railPage) {
    return (
      <div className={cn('flex shrink-0 flex-col', taskPageListChromeHidden && 'hidden')}>
        <RailPageHeader title={translate('worktreeJumpPalette.tasksHeader', 'Tasks')}>
          <TaskPageSourceBar model={model} />
        </RailPageHeader>
        {model.taskSource === 'github' ? (
          <RailPageToolbar>
            <TaskPageGitHubModeControls model={model} />
          </RailPageToolbar>
        ) : null}
        <TaskPageProviderFilters model={model} />
        {notice ? <RailPageNotice>{notice}</RailPageNotice> : null}
      </div>
    )
  }
  return (
    <div className={cn('flex-none flex flex-col gap-2', taskPageListChromeHidden && 'hidden')}>
      <section className="flex flex-col gap-2">
        <div className="flex flex-col gap-2">
          <TaskPageSourceBar model={model} />

          {notice}

          <TaskPageGitHubModeControls model={model} />

          <TaskPageProviderFilters model={model} />
        </div>
      </section>
    </div>
  )
}
