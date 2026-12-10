import { useCallback, useEffect, useRef, useState } from 'react'
import { Archive, FolderOpen, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { translate } from '@/i18n/i18n'
import { revealInFileManager } from '@/lib/reveal-in-file-manager'
import { useAppStore } from '@/store'
import { normalizeExecutionHostId } from '../../../../shared/execution-host'
import { isOneOffWorkstream } from '../../../../shared/fork-workstreams/one-off-run'
import type { WorkstreamSummary } from '../../../../shared/fork-workstreams/workstream-types'
import { getWorkstreamsBridge } from '../../fork-workstreams/workstreams-bridge-access'
import { workstreamRepoLabel } from './WorkstreamBreadcrumb'
import { openWorkstreamHome } from './workstream-home-navigation'

const SEARCH_DEBOUNCE_MS = 250

type ArchiveFilter = 'all' | 'workstreams' | 'one-off'

function matchesArchiveFilter(summary: WorkstreamSummary, filter: ArchiveFilter): boolean {
  if (filter === 'all') {
    return true
  }
  return isOneOffWorkstream(summary) === (filter === 'one-off')
}

function oneOffOutcomeLabel(outcome: NonNullable<WorkstreamSummary['oneOff']>['outcome']): string {
  switch (outcome) {
    case 'finished':
      return translate('components.fork-workstreams.oneOffArchive.outcomeFinished', 'Finished')
    case 'stopped':
      return translate('components.fork-workstreams.oneOffArchive.outcomeStopped', 'Stopped')
    case 'worktree-removed':
      return translate(
        'components.fork-workstreams.oneOffArchive.outcomeWorktreeRemoved',
        'Worktree removed'
      )
    case null:
      return translate('components.fork-workstreams.oneOffArchive.outcomeUnknown', 'Closed')
  }
}

function formatClosedDate(archivedAt: string | null): string | null {
  if (!archivedAt) {
    return null
  }
  const date = new Date(archivedAt)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return translate('components.fork-workstreams.dialogs.archive.closedOn', 'Closed {{date}}', {
    date: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  })
}

function ArchiveRow({
  summary,
  repoLabels,
  reopening,
  onReopen
}: {
  summary: WorkstreamSummary
  repoLabels: readonly string[] | undefined
  reopening: boolean
  onReopen: () => void
}): React.JSX.Element {
  const oneOff = isOneOffWorkstream(summary) ? summary.oneOff : null
  const detail = [
    oneOff
      ? translate(
          'components.fork-workstreams.oneOffArchive.rowDetail',
          'One-off run · {{outcome}}',
          { outcome: oneOffOutcomeLabel(oneOff.outcome) }
        )
      : null,
    oneOff?.workspaceLabel,
    formatClosedDate(summary.archivedAt),
    repoLabels?.join(', ')
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  return (
    <li className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
      <Workflow className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{summary.name}</div>
        {detail ? <div className="truncate text-xs text-muted-foreground">{detail}</div> : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() =>
          void revealInFileManager(
            summary.home.folderPath,
            normalizeExecutionHostId(summary.home.hostId) ?? 'unresolved'
          )
        }
      >
        <FolderOpen aria-hidden="true" />
        {translate('components.fork-workstreams.dialogs.archive.openFolder', 'Open folder')}
      </Button>
      {oneOff ? null : (
        <Button type="button" variant="outline" size="sm" disabled={reopening} onClick={onReopen}>
          {reopening
            ? translate('components.fork-workstreams.dialogs.archive.reopening', 'Reopening…')
            : translate('components.fork-workstreams.dialogs.archive.reopen', 'Reopen')}
        </Button>
      )}
    </li>
  )
}

/** Closed workstreams, searchable by name, with a way to open their folder or reopen them. */
export default function WorkstreamArchivePage(): React.JSX.Element {
  const applyWorkstream = useAppStore((s) => s.applyWorkstream)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const repos = useAppStore((s) => s.repos)
  // closing or reopening a workstream adds or removes an id, so the listing refetches only then
  const activeWorkstreamIds = useAppStore((s) =>
    Object.keys(s.workstreamsById ?? {})
      .sort()
      .join()
  )
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ArchiveFilter>('all')
  const [listing, setListing] = useState<{ query: string; items: WorkstreamSummary[] } | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [repoLabelsById, setRepoLabelsById] = useState<Record<string, readonly string[]>>({})
  const [reopeningId, setReopeningId] = useState<string | null>(null)
  const [reopenFailed, setReopenFailed] = useState(false)
  const generation = useRef(0)
  const requestedRepoLabels = useRef(new Set<string>())

  const load = useCallback(async (searchText: string): Promise<void> => {
    const requestGeneration = ++generation.current
    const bridge = getWorkstreamsBridge()
    if (!bridge) {
      setLoadFailed(true)
      return
    }
    try {
      const listed = await bridge.list(
        searchText ? { archived: true, query: searchText } : { archived: true }
      )
      if (requestGeneration === generation.current) {
        setListing({ query: searchText, items: listed.workstreams })
        setLoadFailed(false)
      }
    } catch {
      if (requestGeneration === generation.current) {
        setLoadFailed(true)
      }
    }
  }, [])

  useEffect(() => {
    const searchText = query.trim()
    if (!searchText) {
      void load('')
      return
    }
    const timer = window.setTimeout(() => void load(searchText), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [load, query, activeWorkstreamIds])

  useEffect(() => {
    const bridge = getWorkstreamsBridge()
    if (!bridge || !listing) {
      return
    }
    for (const { id } of listing.items) {
      if (requestedRepoLabels.current.has(id)) {
        continue
      }
      requestedRepoLabels.current.add(id)
      // the listing carries no members, so repos come from each workstream's own record
      bridge
        .get({ id })
        .then(({ workstream }) => {
          const labels = new Set<string>()
          for (const member of workstream.members) {
            const label = workstreamRepoLabel(member.repoIdentity, repos)
            if (label) {
              labels.add(label)
            }
          }
          setRepoLabelsById((current) => ({ ...current, [id]: [...labels] }))
        })
        .catch(() => undefined)
    }
  }, [listing, repos])

  const reopen = async (id: string): Promise<void> => {
    const bridge = getWorkstreamsBridge()
    if (!bridge || reopeningId) {
      return
    }
    setReopeningId(id)
    setReopenFailed(false)
    try {
      const { workstream } = await bridge.reopen({ id })
      await applyWorkstream(id)
      setListing((current) =>
        current ? { ...current, items: current.items.filter((summary) => summary.id !== id) } : null
      )
      if (!openWorkstreamHome(workstream)) {
        setActiveView('terminal')
      }
    } catch {
      setReopenFailed(true)
    } finally {
      setReopeningId(null)
    }
  }

  const results = listing
    ? listing.items.filter((item) => matchesArchiveFilter(item, filter))
    : null
  const nothingArchived = listing !== null && listing.items.length === 0 && listing.query === ''

  if (nothingArchived) {
    return (
      <section className="flex h-full min-h-0 flex-1 items-center justify-center p-6">
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <Archive className="size-6 text-muted-foreground" aria-hidden="true" />
          <h2 className="text-sm font-semibold">
            {translate(
              'components.fork-workstreams.dialogs.archive.emptyTitle',
              'No closed workstreams'
            )}
          </h2>
          <p className="text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.dialogs.archive.emptyBody',
              'When you close a workstream, its folder and docs land here, ready to search or reopen.'
            )}
          </p>
        </div>
      </section>
    )
  }

  return (
    <section className="scrollbar-sleek flex h-full min-h-0 flex-1 flex-col gap-4 overflow-auto p-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <div>
          <h1 className="text-lg font-semibold">
            {translate('components.fork-workstreams.dialogs.archive.title', 'Archived workstreams')}
          </h1>
          <p className="text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.dialogs.archive.lead',
              'Closed workstreams keep their folder. Reopening starts a fresh orchestrator from the docs.'
            )}
          </p>
        </div>
        <div className="max-w-[420px]">
          <Input
            value={query}
            placeholder={translate(
              'components.fork-workstreams.dialogs.archive.searchPlaceholder',
              'Search names, tickets and docs'
            )}
            aria-label={translate(
              'components.fork-workstreams.dialogs.archive.searchLabel',
              'Search archived workstreams'
            )}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ToggleGroup
            type="single"
            variant="segmented"
            size="xs"
            spacing={1}
            value={filter}
            className="mt-3"
            aria-label={translate(
              'components.fork-workstreams.oneOffArchive.filterLabel',
              'Filter archived runs'
            )}
            onValueChange={(next) => {
              if (next === 'all' || next === 'workstreams' || next === 'one-off') {
                setFilter(next)
              }
            }}
          >
            <ToggleGroupItem value="all">
              {translate('components.fork-workstreams.oneOffArchive.filterAll', 'All')}
            </ToggleGroupItem>
            <ToggleGroupItem value="workstreams">
              {translate(
                'components.fork-workstreams.oneOffArchive.filterWorkstreams',
                'Workstreams'
              )}
            </ToggleGroupItem>
            <ToggleGroupItem value="one-off">
              {translate('components.fork-workstreams.oneOffArchive.filterOneOff', 'One-off runs')}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        {loadFailed ? (
          <p role="alert" className="text-sm text-destructive">
            {translate(
              'components.fork-workstreams.dialogs.archive.loadFailed',
              'Couldn’t load archived workstreams.'
            )}
          </p>
        ) : null}
        {reopenFailed ? (
          <p role="alert" className="text-sm text-destructive">
            {translate(
              'components.fork-workstreams.dialogs.archive.reopenFailed',
              'Couldn’t reopen the workstream.'
            )}
          </p>
        ) : null}
        {results === null && !loadFailed ? (
          <p role="status" className="text-sm text-muted-foreground">
            {translate('components.fork-workstreams.dialogs.archive.loading', 'Loading…')}
          </p>
        ) : null}
        {results !== null && results.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {listing?.query
              ? translate(
                  'components.fork-workstreams.dialogs.archive.noMatches',
                  'No archived workstreams match “{{query}}”.',
                  { query: listing.query }
                )
              : translate(
                  'components.fork-workstreams.oneOffArchive.noFilterMatches',
                  'Nothing archived under this filter.'
                )}
          </p>
        ) : null}
        {results !== null && results.length > 0 ? (
          <ul className="space-y-2">
            {results.map((summary) => (
              <ArchiveRow
                key={summary.id}
                summary={summary}
                repoLabels={repoLabelsById[summary.id]}
                reopening={reopeningId === summary.id}
                onReopen={() => void reopen(summary.id)}
              />
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  )
}
