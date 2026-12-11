import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { cn } from '@/lib/utils'
import { formatBytes } from '@/components/status-bar/workspace-space-format'
import type { WorkspaceCleanupReport } from '../../../../../shared/workspace-cleanup-run'
import { useAppStore } from '@/store'
import { Button } from '../../ui/button'
import { SettingsSubsectionHeader } from '../SettingsFormControls'
import { SearchableSetting } from '../SearchableSetting'
import { matchesSettingsSearch } from '../settings-search'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

function formatRunTime(diffMs: number): string {
  if (Math.abs(diffMs) >= 60_000) {
    return formatUiRelativeTime(diffMs)
  }
  return diffMs < 0
    ? translate('components.settings.workspaceCleanup.status.justNow', 'just now')
    : translate('components.settings.workspaceCleanup.status.inUnderAMinute', 'in under a minute')
}

function formatLastRun(run: WorkspaceCleanupReport['runs'][number], now: number): string {
  const when = formatRunTime(Math.min(-1, run.finishedAt - now))
  if (run.error) {
    return translate(
      'components.settings.workspaceCleanup.status.lastRunFailed',
      "Last run {{when}} couldn't finish: {{error}}",
      { when, error: run.error }
    )
  }
  const removed = run.counts.removed + run.counts.archived
  const chats = run.chatHistory?.deleted ?? 0
  if (removed === 0 && chats > 0) {
    return translate(
      'components.settings.workspaceCleanup.status.lastRunChats',
      'Last run {{when}} moved {{count}} transcripts from deleted workspaces to Trash.',
      {
        when,
        count: chats,
        defaultValue_one: 'Last run {{when}} moved 1 transcript from a deleted workspace to Trash.'
      }
    )
  }
  if (removed === 0) {
    return translate(
      'components.settings.workspaceCleanup.status.lastRunNothing',
      'Last run {{when}} removed nothing.',
      { when }
    )
  }
  return run.freedBytes > 0
    ? translate(
        'components.settings.workspaceCleanup.status.lastRunFreed',
        'Last run {{when}} removed {{count}} workspaces and freed {{size}}.',
        {
          when,
          count: removed,
          size: formatBytes(run.freedBytes),
          defaultValue_one: 'Last run {{when}} removed 1 workspace and freed {{size}}.'
        }
      )
    : translate(
        'components.settings.workspaceCleanup.status.lastRunRemoved',
        'Last run {{when}} removed {{count}} workspaces.',
        { when, count: removed, defaultValue_one: 'Last run {{when}} removed 1 workspace.' }
      )
}

export function WorkspaceCleanupAutomaticSection({
  local = false,
  anyRuleOn,
  report,
  readAt,
  cleaningUp,
  onCleanUpNow,
  showRules,
  children
}: {
  local?: boolean
  anyRuleOn: boolean
  report: WorkspaceCleanupReport | null
  readAt: number
  cleaningUp: boolean
  onCleanUpNow: () => void
  showRules: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const query = useAppStore((state) => state.settingsSearchQuery)
  const search = getWorkspaceCleanupSettingsSearchParts()
  const lastRun = report?.runs[0]
  const running = cleaningUp || report?.running === true
  const runningText = translate(
    'components.settings.workspaceCleanup.automatic.running',
    'Removing what your rules match…'
  )
  const runId = report ? (lastRun?.id ?? null) : undefined
  const [announcement, setAnnouncement] = useState<{
    running: boolean
    runId: string | null | undefined
    text: string
    slot: 0 | 1
  }>({
    running,
    runId,
    text: '',
    slot: 0
  })
  if (running !== announcement.running || runId !== announcement.runId) {
    const newRun =
      announcement.runId !== undefined && lastRun && lastRun.id !== announcement.runId
        ? lastRun
        : null
    const parts = [
      newRun ? formatLastRun(newRun, readAt) : null,
      running && !announcement.running ? runningText : null
    ].filter((part): part is string => part !== null)
    const text = parts.length > 0 ? parts.join(' ') : null
    setAnnouncement({
      running,
      runId,
      text: text ?? announcement.text,
      slot: text === null ? announcement.slot : announcement.slot === 0 ? 1 : 0
    })
  }
  const details: string[] = []
  if (!anyRuleOn) {
    details.push(
      translate(
        'components.settings.workspaceCleanup.automatic.offDetail',
        'Turn on a rule to remove workspaces on a schedule.'
      )
    )
  } else if (running) {
    details.push(runningText)
  } else {
    if (lastRun) {
      details.push(formatLastRun(lastRun, readAt))
    }
    if (report?.nextRunAt) {
      details.push(
        translate('components.settings.workspaceCleanup.status.nextRun', 'Next run {{when}}.', {
          when: formatRunTime(Math.max(0, report.nextRunAt - readAt))
        })
      )
    }
  }

  const title = (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="whitespace-nowrap">
        {translate('components.settings.workspaceCleanup.automatic.title', 'Automatic cleanup')}
      </span>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2 text-2xs font-medium leading-5 text-muted-foreground">
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 rounded-full',
            anyRuleOn ? 'bg-status-success' : 'bg-muted-foreground/60'
          )}
        />
        {anyRuleOn
          ? translate('components.settings.workspaceCleanup.automatic.on', 'On')
          : translate('components.settings.workspaceCleanup.automatic.off', 'Off')}
      </span>
    </span>
  )
  const description =
    details.length > 0 ? <span className="tabular-nums">{details.join(' ')}</span> : null
  const action = anyRuleOn ? (
    <Button variant="outline" size="sm" disabled={running} onClick={onCleanUpNow}>
      {running ? (
        <>
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          {translate('components.settings.workspaceCleanup.automatic.runningButton', 'Running…')}
        </>
      ) : (
        translate('components.settings.workspaceCleanup.automatic.runNow', 'Run rules now')
      )}
    </Button>
  ) : null

  const announcer = (
    <>
      <span role="status" className="sr-only">
        {announcement.slot === 0 ? announcement.text : ''}
      </span>
      <span role="status" className="sr-only">
        {announcement.slot === 1 ? announcement.text : ''}
      </span>
    </>
  )
  const showHeading = showRules || matchesSettingsSearch(query, [search.status])
  return (
    <>
      {announcer}
      {showHeading ? (
        <section className="space-y-3">
          <SearchableSetting {...search.status} forceVisible>
            <SettingsSubsectionHeader
              settingKeys={local ? ['workspaceCleanupPolicy'] : undefined}
              title={title}
              description={description}
              action={action}
              wrapAction
            />
          </SearchableSetting>
          {showRules ? (
            <div>
              {children}
              {query.trim() === '' ? (
                <p className="border-t border-border/50 pt-3 text-xs text-muted-foreground">
                  {translate(
                    'components.settings.workspaceCleanup.rules.branchNote',
                    'Merged branches are deleted with their workspace. Unmerged branches are kept.'
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  )
}
