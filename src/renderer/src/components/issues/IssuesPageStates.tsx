import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'

export function IssuesLoadingRows(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={translate('issues.state.loading', 'Loading issues')}
      className="flex flex-col gap-1 py-2"
    >
      {Array.from({ length: 7 }, (_, index) => (
        <div key={index} className="mx-3 h-7 animate-pulse rounded-md bg-muted" />
      ))}
    </div>
  )
}

export function IssuesEmptyState({
  onNewIssue,
  disabled
}: {
  onNewIssue: () => void
  disabled: boolean
}): React.JSX.Element {
  return (
    <div className="mx-auto flex max-w-sm flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <h2 className="text-base font-semibold">
        {translate('issues.empty.title', 'No issues yet')}
      </h2>
      <p className="text-sm text-muted-foreground">
        {translate(
          'issues.empty.body',
          "Agents file what they notice but don't fix, and it lands in Triage. You can file one yourself too."
        )}
      </p>
      <Button disabled={disabled} onClick={onNewIssue}>
        {translate('issues.toolbar.newIssue', 'New issue')}
      </Button>
    </div>
  )
}

export function IssuesErrorState({
  remote,
  detail,
  onRetry
}: {
  remote: boolean
  detail: string
  onRetry: () => void
}): React.JSX.Element {
  return (
    <div className="mx-auto flex max-w-sm flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <h2 className="text-base font-semibold">
        {remote
          ? translate('issues.error.remoteTitle', "Can't reach this host")
          : translate('issues.error.localTitle', "Can't load issues")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {remote
          ? translate(
              'issues.error.remoteBody',
              "Issues for this project live on the remote host, which isn't responding. Nothing you saw is lost."
            )
          : translate(
              'issues.error.localBody',
              'Issues could not be read. Nothing you saw is lost.'
            )}
      </p>
      <p className="text-xs text-muted-foreground">{detail}</p>
      <Button variant="outline" onClick={onRetry}>
        {translate('issues.error.retry', 'Retry')}
      </Button>
    </div>
  )
}

export function IssuesReadOnlyBanner(): React.JSX.Element {
  return (
    <div
      role="status"
      className="border-b border-status-warning-border bg-status-warning-background px-3 py-1.5 text-sm font-medium text-status-warning-foreground"
    >
      {translate('issues.banner.readOnly', 'This host needs an update to edit issues')}
    </div>
  )
}
