import { translate } from '@/i18n/i18n'
import { SettingsSubsectionHeader } from '../SettingsFormControls'
import { WorkspaceCleanupActivityList } from './workspace-cleanup-activity-list'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import type { WorkspaceCleanupHostReport } from './use-workspace-cleanup-host-activity'

/** What each run removed and kept, or why there is nothing to show. */
export function WorkspaceCleanupActivitySection({
  hostReport
}: {
  hostReport: WorkspaceCleanupHostReport
}): React.JSX.Element {
  const search = getWorkspaceCleanupSettingsSearchParts()
  const report = hostReport.state === 'ready' ? hostReport.report : null
  const note =
    hostReport.state === 'error'
      ? translate(
          'components.settings.workspaceCleanup.activity.loadFailed',
          "Couldn't load activity: {{error}}",
          { error: hostReport.message }
        )
      : report && report.runs.length === 0
        ? translate(
            'components.settings.workspaceCleanup.activity.empty',
            "Cleanup hasn't run yet."
          )
        : null
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader title={search.activity.title} />
      {note ? <p className="py-2 text-xs text-muted-foreground">{note}</p> : null}
      {report && report.runs.length > 0 ? (
        <WorkspaceCleanupActivityList runs={report.runs} />
      ) : null}
    </section>
  )
}
