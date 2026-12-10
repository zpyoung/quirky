import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { WorkstreamOneOffPreflightResult } from '../../../../shared/fork-workstreams/one-off-run-contract'

const DIRTY_FILE_PREVIEW_LIMIT = 8

type ActiveRun = NonNullable<WorkstreamOneOffPreflightResult['activeRun']>
type OtherWorkstream = NonNullable<WorkstreamOneOffPreflightResult['otherWorkstream']>

export function DirtyFilesNote({ files }: { files: readonly string[] }): React.JSX.Element {
  if (files.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.fork-workstreams.one-off-dialogs.run.cleanTree',
          'Working tree is clean.'
        )}
      </p>
    )
  }
  const shown = files.slice(0, DIRTY_FILE_PREVIEW_LIMIT)
  return (
    <div
      data-testid="run-pipeline-dirty-note"
      className="space-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
    >
      <p className="text-foreground">
        {files.length === 1
          ? translate(
              'components.fork-workstreams.one-off-dialogs.run.dirtyOne',
              '1 uncommitted file will be part of this run:'
            )
          : translate(
              'components.fork-workstreams.one-off-dialogs.run.dirtyOther',
              '{{count}} uncommitted files will be part of this run:',
              { count: files.length }
            )}
      </p>
      <ul className="space-y-0.5 font-mono">
        {shown.map((file) => (
          <li key={file} className="truncate" title={file}>
            {file}
          </li>
        ))}
      </ul>
      {files.length > shown.length ? (
        <p>
          {translate(
            'components.fork-workstreams.one-off-dialogs.run.dirtyMore',
            'and {{count}} more',
            {
              count: files.length - shown.length
            }
          )}
        </p>
      ) : null}
    </div>
  )
}

function Notice({
  testId,
  role,
  children
}: {
  testId: string
  role: 'status' | 'alert'
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role={role}
      data-testid={testId}
      className="flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-foreground"
    >
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  )
}

function OpenThatRunButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <Button type="button" variant="link" className="h-auto p-0 text-xs" onClick={onClick}>
      {translate('components.fork-workstreams.one-off-dialogs.run.openThatRun', 'Open that run')}
    </Button>
  )
}

export function ActiveRunNote({
  activeRun,
  onOpenRun
}: {
  activeRun: ActiveRun
  onOpenRun: (workstreamId: string) => void
}): React.JSX.Element {
  return (
    <Notice testId="run-pipeline-active-run" role="status">
      <p>
        {translate(
          'components.fork-workstreams.one-off-dialogs.run.activeRun',
          '{{name}} is already running here.',
          { name: activeRun.name }
        )}
      </p>
      <OpenThatRunButton onClick={() => onOpenRun(activeRun.workstreamId)} />
    </Notice>
  )
}

export function InWorkstreamNote({
  otherWorkstream
}: {
  otherWorkstream: OtherWorkstream
}): React.JSX.Element {
  return (
    <Notice testId="run-pipeline-in-workstream" role="status">
      <p>
        {translate(
          'components.fork-workstreams.one-off-dialogs.run.inWorkstream',
          'In workstream {{name}}. Use its pipeline instead.',
          { name: otherWorkstream.name }
        )}
      </p>
    </Notice>
  )
}

export function LiveAgentNote({
  sessions
}: {
  sessions: WorkstreamOneOffPreflightResult['liveAgentSessions']
}): React.JSX.Element | null {
  if (sessions.length === 0) {
    return null
  }
  return (
    <Notice testId="run-pipeline-busy-warning" role="status">
      <p>
        {sessions.length === 1
          ? translate(
              'components.fork-workstreams.one-off-dialogs.run.liveAgentOne',
              'A {{label}} session is active in this worktree. Stage agents will edit the same files while it works.',
              { label: sessions[0]?.label ?? '' }
            )
          : translate(
              'components.fork-workstreams.one-off-dialogs.run.liveAgentMany',
              '{{count}} agent sessions are active in this worktree. Stage agents will edit the same files while they work.',
              { count: sessions.length }
            )}
      </p>
    </Notice>
  )
}

export function RaceLostNote({
  message,
  activeRun,
  onOpenRun
}: {
  message: string
  activeRun: ActiveRun | null
  onOpenRun: (workstreamId: string) => void
}): React.JSX.Element {
  return (
    <Notice testId="run-pipeline-race-lost" role="alert">
      <p>{message}</p>
      {activeRun ? <OpenThatRunButton onClick={() => onOpenRun(activeRun.workstreamId)} /> : null}
    </Notice>
  )
}
