import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

const SKELETON_WIDTHS = ['w-4/5', 'w-3/4', 'w-5/6', 'w-3/5', 'w-2/3']

export function ArtifactsPageSkeleton(): React.JSX.Element {
  return (
    <div role="status" className="space-y-3 px-4 py-4 sm:px-6">
      <span className="sr-only">
        {translate('auto.components.artifacts.loading', 'Loading artifacts')}
      </span>
      {SKELETON_WIDTHS.map((width) => (
        <div
          key={width}
          aria-hidden="true"
          className={`h-5 rounded-md bg-muted motion-safe:animate-pulse ${width}`}
        />
      ))}
    </div>
  )
}

export function ArtifactsPageEmpty({
  filtered,
  onOpenFolder,
  onReset
}: {
  filtered: boolean
  onOpenFolder: () => void
  onReset: () => void
}): React.JSX.Element {
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-col items-center gap-2 overflow-auto p-8 text-center">
      <h2 className="font-semibold">
        {filtered
          ? translate('auto.components.artifacts.noMatches', 'No matching artifacts')
          : translate('auto.components.artifacts.empty', 'No artifacts')}
      </h2>
      {!filtered && (
        <p className="text-sm text-muted-foreground">
          {translate(
            'auto.components.artifacts.emptyDescription',
            'Reports and pages agents publish locally show up here.'
          )}
        </p>
      )}
      <Button type="button" size="xs" variant="outline" onClick={filtered ? onReset : onOpenFolder}>
        {filtered
          ? translate('auto.components.artifacts.resetSearch', 'Clear search and filters')
          : translate('auto.components.artifacts.openFolder', 'Open artifacts folder')}
      </Button>
    </div>
  )
}

export function ArtifactTrashAnnouncement({
  count,
  version
}: {
  count: number
  version: number
}): React.JSX.Element {
  return (
    <div className="sr-only" role="status">
      {count > 0 && (
        <span key={version}>
          {count === 1
            ? translate('auto.components.artifacts.deletedOne', 'Moved 1 artifact to Trash.')
            : translate(
                'auto.components.artifacts.deletedMany',
                'Moved {{count}} artifacts to Trash.',
                { count }
              )}
        </span>
      )}
    </div>
  )
}
