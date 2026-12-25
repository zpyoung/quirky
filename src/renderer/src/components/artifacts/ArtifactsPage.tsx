import { RefreshCw, Search, Trash2 } from 'lucide-react'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import { pruneSelection } from '@/lib/list-multi-selection'
import type { LocalArtifact } from '../../../../shared/local-artifacts'
import { ArtifactListFilterMenu } from './ArtifactListFilterMenu'
import { ArtifactListTable } from './ArtifactListTable'
import { ArtifactCaptureButtons } from './ArtifactCaptureButtons'
import { ArtifactTrashDialog } from './ArtifactTrashDialog'
import {
  ArtifactTrashAnnouncement,
  ArtifactsPageEmpty,
  ArtifactsPageSkeleton
} from './ArtifactsPageStates'
import { useLocalArtifactTrash } from './use-local-artifact-trash'
import {
  artifactSelectionKey,
  DEFAULT_ARTIFACT_SORT,
  EMPTY_ARTIFACT_FILTER,
  filterArtifacts,
  nextArtifactSort,
  sortArtifacts,
  toggleArtifactRange,
  type ArtifactListFilter
} from './artifact-list-view'
import { setsEqual } from '../../../../shared/set-membership'

const EMPTY_ARTIFACTS: readonly LocalArtifact[] = []
const EMPTY_SELECTION_IDS = new Set<string>()
const EMPTY_SELECTION = { selectedIds: EMPTY_SELECTION_IDS, anchorId: null }
const UNAVAILABLE_ARTIFACTS = 'unavailable'

type ListState = {
  loading: boolean
  artifacts: readonly LocalArtifact[] | null
  error: 'permission-denied' | 'unavailable' | null
}

export default function ArtifactsPage(): React.JSX.Element {
  const title = useId()
  const page = useRef<HTMLElement>(null)
  const filters = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const refresh = useRef<HTMLButtonElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  const selectionBar = useRef<HTMLDivElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement>(null)
  const focusBeforeListChange = useRef<HTMLElement | null>(null)
  const [list, setList] = useState<ListState>({ loading: true, artifacts: null, error: null })
  const [loadVersion, setLoadVersion] = useState(0)
  const [filter, setFilter] = useState<ArtifactListFilter>(EMPTY_ARTIFACT_FILTER)
  const [now, setNow] = useState(Date.now)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState(DEFAULT_ARTIFACT_SORT)
  const [selection, setSelection] = useState<{
    selectedIds: ReadonlySet<string>
    anchorId: string | null
  }>(EMPTY_SELECTION)
  const [trashDialog, setTrashDialog] = useState({ open: false, batch: EMPTY_ARTIFACTS })
  const [actionError, setActionError] = useState<string | null>(null)
  const { deleting, deleted, trash } = useLocalArtifactTrash((removed) => {
    const keys = new Set(removed.map(artifactSelectionKey))
    const active = document.activeElement
    if (active instanceof HTMLElement && page.current?.contains(active)) {
      focusBeforeListChange.current = active
    }
    setList((state) => ({
      ...state,
      artifacts:
        state.artifacts?.filter((artifact) => !keys.has(artifactSelectionKey(artifact))) ?? null
    }))
  }, setActionError)

  useEffect(() => {
    page.current?.focus({ preventScroll: true })
  }, [])

  useLayoutEffect(() => {
    const previous = focusBeforeListChange.current
    focusBeforeListChange.current = null
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      filters.current?.focus({ preventScroll: true })
    }
  }, [list.artifacts])

  useEffect(() => {
    let current = true
    const load = async (): Promise<void> => {
      try {
        const result = await window.api.localArtifacts.list()
        if (!current) {
          return
        }
        if (result.status === 'ok') {
          if (retry.current && document.activeElement === retry.current) {
            refresh.current?.focus({ preventScroll: true })
          }
          setNow(Date.now())
          setList({ loading: false, artifacts: result.artifacts, error: null })
        } else {
          setList((state) => ({ ...state, loading: false, error: result.status }))
        }
      } catch {
        if (current) {
          setList((state) => ({ ...state, loading: false, error: UNAVAILABLE_ARTIFACTS }))
        }
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [loadVersion])

  const locale = getIntlLocale()
  const artifacts = list.artifacts ?? EMPTY_ARTIFACTS
  const sorted = useMemo(() => sortArtifacts(artifacts, sort, locale), [artifacts, sort, locale])
  const matches = useMemo(
    () => filterArtifacts(sorted, filter, query, now, locale),
    [sorted, filter, query, now, locale]
  )
  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const artifact of artifacts) {
      counts.set(artifact.type, (counts.get(artifact.type) ?? 0) + 1)
    }
    return counts
  }, [artifacts])
  const visibleIds = useMemo(() => matches.map(artifactSelectionKey), [matches])
  const [lastVisible, setLastVisible] = useState(visibleIds)
  if (lastVisible !== visibleIds) {
    setLastVisible(visibleIds)
    if (selection.selectedIds.size > 0 || selection.anchorId !== null) {
      const next = pruneSelection(selection.selectedIds, selection.anchorId, visibleIds)
      if (
        next.anchorId !== selection.anchorId ||
        !setsEqual(next.selectedIds, selection.selectedIds)
      ) {
        setSelection(next)
      }
    }
  }
  const { selectedIds, anchorId } = selection
  const selectionCount = selectedIds.size
  const onlySelected =
    selectionCount === 1
      ? matches.find((artifact) => selectedIds.has(artifactSelectionKey(artifact)))
      : undefined
  const selectionLabel = translate('auto.components.artifacts.selected', '{{count}} selected', {
    count: selectionCount
  })
  const busy = list.loading || deleting

  const closeTrashDialog = (): void => setTrashDialog((current) => ({ ...current, open: false }))

  const reload = (): void => {
    if (!busy) {
      setList((state) => ({ ...state, loading: true }))
      setActionError(null)
      setLoadVersion((version) => version + 1)
    }
  }

  const clearSelection = (): void => {
    if (selectionBar.current?.contains(document.activeElement)) {
      filters.current?.focus({ preventScroll: true })
    }
    setSelection(EMPTY_SELECTION)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    ) {
      return
    }
    const mod = getShortcutPlatform() === 'darwin' ? event.metaKey : event.ctrlKey
    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      event.stopPropagation()
      search.current?.focus()
      search.current?.select()
    } else if (
      event.key === 'Escape' &&
      ((query && event.target === search.current) || selectionCount > 0)
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (query && event.target === search.current) {
        setQuery('')
      } else {
        clearSelection()
      }
    }
  }

  const openFolder = async (): Promise<void> => {
    try {
      setActionError(null)
      await window.api.localArtifacts.openFolder()
    } catch {
      setActionError(
        translate(
          'auto.components.artifacts.openFolderFailed',
          'Could not open the artifacts folder.'
        )
      )
    }
  }

  const reveal = async (artifact: LocalArtifact): Promise<void> => {
    try {
      setActionError(null)
      await window.api.localArtifacts.reveal({ entry: artifact.entry, revision: artifact.revision })
    } catch {
      setActionError(
        translate(
          'auto.components.artifacts.revealFailed',
          'Could not show the artifact in Finder. Refresh to check whether it changed.'
        )
      )
    }
  }

  const clearFiltersAndQuery = (): void => {
    setFilter(EMPTY_ARTIFACT_FILTER)
    setQuery('')
    search.current?.focus()
  }
  const searchLabel = translate('auto.components.artifacts.search', 'Search artifacts')
  const deleteLabel = translate('auto.components.artifacts.delete', 'Delete')
  return (
    <section
      ref={page}
      tabIndex={-1}
      aria-labelledby={title}
      onKeyDown={onKeyDown}
      className="@container/artifacts flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground outline-none"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3 sm:px-6">
        <h1 id={title} className="text-base font-semibold">
          {translate('auto.components.artifacts.title', 'Artifacts')}
        </h1>
        <span className="min-w-6 rounded-full bg-muted px-1.5 text-center text-xs text-muted-foreground tabular-nums">
          {list.error === null && list.artifacts !== null ? artifacts.length : null}
        </span>
        <Button
          ref={refresh}
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto"
          aria-disabled={busy}
          onClick={reload}
        >
          <RefreshCw
            aria-hidden="true"
            className={list.loading ? 'motion-safe:animate-spin' : undefined}
          />
          {translate('auto.components.artifacts.refresh', 'Refresh')}
        </Button>
      </header>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 sm:px-6">
        <ArtifactListFilterMenu
          filter={filter}
          typeCounts={typeCounts}
          onChange={(next) => {
            setFilter(next)
            setNow(Date.now())
          }}
          trigger={filters}
        />
        {selectionCount > 0 && (
          <div ref={selectionBar} className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold tabular-nums">{selectionLabel}</span>
            <Button
              ref={deleteTrigger}
              type="button"
              variant="destructive"
              size="xs"
              aria-disabled={busy}
              aria-busy={deleting || undefined}
              onClick={() => {
                if (!busy) {
                  setTrashDialog({
                    open: true,
                    batch: matches.filter((artifact) =>
                      selectedIds.has(artifactSelectionKey(artifact))
                    )
                  })
                }
              }}
            >
              {deleting ? (
                <RefreshCw aria-hidden="true" className="motion-safe:animate-spin" />
              ) : (
                <Trash2 aria-hidden="true" />
              )}
              {deleteLabel}
            </Button>
            {onlySelected ? <ArtifactCaptureButtons artifact={onlySelected} /> : null}
            <Button type="button" variant="ghost" size="xs" onClick={clearSelection}>
              {translate('auto.components.artifacts.clearSelection', 'Clear')}
            </Button>
          </div>
        )}
        <div className="relative ml-auto min-w-32 flex-1 @lg/artifacts:max-w-60">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={search}
            type="search"
            className="h-7 pl-7 text-sm"
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={query}
            maxLength={256}
            onChange={(event) => setQuery(event.target.value.slice(0, 256))}
          />
        </div>
      </div>
      <div className="sr-only" role="status">
        {selectionCount > 0 && !deleting ? selectionLabel : ''}
      </div>
      <ArtifactTrashAnnouncement count={deleted.count} version={deleted.version} />
      {list.error && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive sm:px-6"
        >
          {list.error === 'permission-denied'
            ? translate(
                'auto.components.artifacts.permissionDenied',
                'Could not read the artifacts folder (permission denied).'
              )
            : translate(
                'auto.components.artifacts.loadFailed',
                'Could not read the artifacts folder.'
              )}
          <Button
            ref={retry}
            type="button"
            size="xs"
            variant="outline"
            aria-disabled={busy}
            onClick={reload}
          >
            {translate('auto.components.artifacts.retry', 'Retry')}
          </Button>
        </div>
      )}
      {actionError && (
        <div
          role="alert"
          className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive sm:px-6"
        >
          {actionError}
        </div>
      )}
      {list.loading && list.artifacts === null ? (
        <ArtifactsPageSkeleton />
      ) : matches.length > 0 ? (
        <ArtifactListTable
          artifacts={matches}
          now={now}
          sort={sort}
          onSort={(field) => setSort((previous) => nextArtifactSort(previous, field))}
          checked={selectedIds}
          onToggle={(key, range) =>
            setSelection({
              selectedIds: toggleArtifactRange(
                selectedIds,
                visibleIds,
                range ? anchorId : null,
                key
              ),
              anchorId: key
            })
          }
          onToggleAll={() => {
            if (selectionCount === matches.length) {
              clearSelection()
            } else {
              setSelection({ selectedIds: new Set(visibleIds), anchorId: null })
            }
          }}
          onReveal={(artifact) => void reveal(artifact)}
        />
      ) : list.artifacts !== null && list.error === null ? (
        <ArtifactsPageEmpty
          filtered={artifacts.length > 0}
          onOpenFolder={() => void openFolder()}
          onReset={clearFiltersAndQuery}
        />
      ) : null}
      <ArtifactTrashDialog
        open={trashDialog.open}
        batch={trashDialog.batch}
        onClose={closeTrashDialog}
        onRestoreFocus={() => {
          const target = deleteTrigger.current ?? filters.current
          target?.focus({ preventScroll: true })
        }}
        onConfirm={(batch) => {
          closeTrashDialog()
          void trash(batch)
        }}
      />
    </section>
  )
}
