import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { translate } from '@/i18n/i18n'
import type {
  LiaisonSummaryReason,
  LiaisonSummaryVersion
} from '../../../../../shared/fork-workstreams/liaison-summary-types'
import { diffWords, type WordDiffSegment } from './liaison-summary-word-diff'
import { SUMMARY_PARTS, summaryPartLabel } from './summary-part-labels'

function reasonLabel(reason: LiaisonSummaryReason): string {
  switch (reason) {
    case 'first-report':
      return translate('components.fork-workstreams.dashboard.historyReasonFirst', 'first report')
    case 'report':
      return translate(
        'components.fork-workstreams.dashboard.historyReasonReport',
        'after orchestrator report'
      )
    case 'milestone':
      return translate(
        'components.fork-workstreams.dashboard.historyReasonMilestone',
        'after milestone'
      )
    case 'asked':
      return translate('components.fork-workstreams.dashboard.historyReasonAsked', 'you asked')
  }
}

function formatWrittenAt(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function DiffText({ segments }: { segments: readonly WordDiffSegment[] }): React.JSX.Element {
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === 'added' ? (
          <ins key={index} className="bg-accent font-medium text-foreground no-underline">
            {segment.text}{' '}
          </ins>
        ) : segment.kind === 'removed' ? (
          <del key={index} className="text-muted-foreground">
            {segment.text}{' '}
          </del>
        ) : (
          <span key={index}>{segment.text} </span>
        )
      )}
    </>
  )
}

function VersionEntry({
  version,
  previous
}: {
  version: LiaisonSummaryVersion
  previous: LiaisonSummaryVersion | undefined
}): React.JSX.Element {
  const parts = SUMMARY_PARTS.filter(
    (part) => previous === undefined || version[part] !== previous[part]
  )
  return (
    <li data-testid="summary-history-version" className="flex flex-col gap-1 py-3 text-sm">
      <div className="text-xs text-muted-foreground">
        {translate('components.fork-workstreams.dashboard.historyVersion', 'v{{version}}', {
          version: version.version
        })}
        {' · '}
        {formatWrittenAt(version.writtenAt)}
        {' · '}
        {reasonLabel(version.reason)}
      </div>
      {parts.map((part) => (
        <p key={part} data-testid="summary-history-part" data-part={part} className="min-w-0">
          <span className="font-medium">{summaryPartLabel(part)} </span>
          {previous === undefined ? (
            version[part]
          ) : (
            <DiffText segments={diffWords(previous[part], version[part])} />
          )}
        </p>
      ))}
    </li>
  )
}

/** Every stored summary version, newest first, each with when it was written and what it changed. */
export function SummaryHistorySheet({
  versions,
  onClose
}: {
  versions: readonly LiaisonSummaryVersion[]
  onClose: () => void
}): React.JSX.Element {
  const newestFirst = versions.toReversed()
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <SheetContent side="right" aria-describedby={undefined} data-testid="summary-history-sheet">
        <SheetHeader>
          <SheetTitle>
            {translate('components.fork-workstreams.dashboard.historyTitle', 'Summary history')}
          </SheetTitle>
        </SheetHeader>
        <ul className="scrollbar-sleek flex min-h-0 flex-1 flex-col divide-y divide-border overflow-auto px-4 pb-4">
          {newestFirst.map((version, index) => (
            <VersionEntry
              key={version.version}
              version={version}
              previous={newestFirst[index + 1]}
            />
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  )
}
