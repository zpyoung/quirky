import { useCallback, useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { GitBranch, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { callScm, type ScmClient } from '@/runtime/runtime-scm-client'
import type { GitScmHead } from '../../../../../shared/git-graph-types'
import type { GitHistoryItem, GitHistoryItemRef } from '../../../../../shared/git-history-types'
import {
  appendGitHistoryViewModels,
  buildDefaultGitHistoryColorMap,
  type GitHistoryGraphFrontier,
  type GitHistoryItemViewModel
} from '../../../../../shared/git-history-graph'
import { GitHistoryGraphSvg } from '../../right-sidebar/source-control/sync/git-history-graph-svg'
import { GitGraphDetails } from './git-graph-details'
import { ScmOptionPicker } from '../../right-sidebar/scm-branches/scm-option-picker'

const ROW_HEIGHT = 24
const THRESHOLD = ROW_HEIGHT * 6

function GitGraphHistory({
  client,
  refName,
  onRefs
}: {
  client: ScmClient
  refName: string
  onRefs: (refs: GitHistoryItemRef[] | undefined) => void
}): React.JSX.Element {
  const scroll = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | null>(null)
  const frontier = useRef<GitHistoryGraphFrontier>({ colorIndex: -1, frontier: [] })
  const [pages, setPages] = useState<GitHistoryItemViewModel[][]>([])
  const [count, setCount] = useState(0)
  const [cursor, setCursor] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [expectedHead, setExpectedHead] = useState<GitScmHead>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [selected, setSelected] = useState<GitHistoryItem>()
  const [version, setVersion] = useState(0)
  const getScrollElement = useCallback(() => scroll.current, [])
  const estimateSize = useCallback(() => ROW_HEIGHT, [])
  const virtualizer = useVirtualizer({ count, getScrollElement, estimateSize, overscan: 8 })

  const load = useCallback(
    async (next?: string) => {
      if (pending.current) {
        return
      }
      const controller = new AbortController()
      pending.current = controller
      setError(undefined)
      setLoading(true)
      try {
        const reply = await callScm(
          client,
          { kind: 'graph', ref: refName || undefined, cursor: next },
          controller.signal
        )
        if (controller.signal.aborted || reply.kind !== 'graph') {
          return
        }
        const { page } = reply
        if (!next) {
          onRefs(page.refs)
          setSelected(page.items[0])
          const head = page.currentRef
          setExpectedHead(
            head?.revision
              ? {
                  ref: head.id.startsWith('refs/heads/') ? head.id : null,
                  oid: head.revision
                }
              : undefined
          )
        }
        const { rows, next: nextFrontier } = appendGitHistoryViewModels(
          page.items,
          frontier.current,
          buildDefaultGitHistoryColorMap(page),
          page.currentRef
        )
        frontier.current = nextFrontier
        setPages((previous) => [...previous, rows])
        setCount((previous) => previous + rows.length)
        setCursor(page.nextCursor)
        setTruncated(page.truncated === true)
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      } finally {
        if (pending.current === controller) {
          pending.current = null
          setLoading(false)
        }
      }
    },
    [client, onRefs, refName]
  )

  useEffect(() => {
    void load()
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [load, version])

  const fillViewport = useCallback(() => {
    const pane = scroll.current
    if (
      pane?.clientHeight &&
      cursor &&
      !loading &&
      !error &&
      pane.scrollHeight - pane.scrollTop - pane.clientHeight < THRESHOLD
    ) {
      void load(cursor)
    }
  }, [cursor, error, load, loading])

  useEffect(() => {
    const pane = scroll.current
    if (!pane) {
      return
    }
    fillViewport()
    const observer = new ResizeObserver(fillViewport)
    observer.observe(pane)
    return () => observer.disconnect()
  }, [fillViewport, count])

  const reload = (): void => {
    pending.current?.abort()
    pending.current = null
    frontier.current = { colorIndex: -1, frontier: [] }
    setPages([])
    setCount(0)
    setCursor(null)
    setTruncated(false)
    setExpectedHead(undefined)
    setSelected(undefined)
    setVersion((previous) => previous + 1)
  }
  const firstPageSize = pages[0]?.length ?? 1
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className="scrollbar-editor min-h-0 flex-1 overflow-auto"
          data-testid="git-graph-viewport"
          ref={scroll}
          onScroll={fillViewport}
        >
          <div
            className="relative min-w-max"
            style={{ height: virtualizer.getTotalSize() }}
            aria-label={translate('scmGraph.history', 'Commit history')}
          >
            {virtualizer.getVirtualItems().map(({ index, start }) => {
              const row = pages[Math.floor(index / firstPageSize)]?.[index % firstPageSize]
              if (!row) {
                return null
              }
              const { historyItem: commit } = row
              return (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  key={commit.id}
                  data-current={selected?.id === commit.id}
                  aria-pressed={selected?.id === commit.id}
                  className="absolute inset-x-0 min-w-full justify-start rounded-none px-2 text-left font-normal focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[current=true]:bg-accent"
                  style={{ top: start }}
                  onClick={() => setSelected(commit)}
                >
                  <span className="shrink-0">
                    <GitHistoryGraphSvg viewModel={row} />
                  </span>
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {commit.displayId}
                  </span>
                  {row.kind === 'HEAD' && (
                    <span className="shrink-0 font-mono text-primary">
                      {translate(
                        'auto.components.editor.git.graph.git.graph.tab.2801e310e4',
                        'HEAD'
                      )}
                    </span>
                  )}
                  {commit.references?.map((ref) => (
                    <span
                      key={ref.id}
                      className="shrink-0 rounded-sm border border-border px-1 font-mono text-2xs"
                      title={ref.id}
                    >
                      {ref.name}
                    </span>
                  ))}
                  <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
                </Button>
              )
            })}
          </div>
          {!count && !loading && !error && (
            <p className="p-3 text-sm text-muted-foreground">
              {translate('scmGraph.empty', 'No commits in this history.')}
            </p>
          )}
          {truncated && (
            <p className="p-3 text-xs text-muted-foreground">
              {translate(
                'scmGraph.historyLimit',
                'This view reached its history limit. Select a ref to narrow the results.'
              )}
            </p>
          )}
          {loading && (
            <p role="status" className="p-3 text-xs text-muted-foreground">
              {translate('scmGraph.loading', 'Loading commits…')}
            </p>
          )}
          {error && (
            <div role="alert" className="flex items-center gap-2 p-3 text-xs text-destructive">
              {error}
              <Button variant="outline" size="xs" onClick={reload}>
                {translate('scmGraph.refresh', 'Refresh')}
              </Button>
            </div>
          )}
        </div>
      </div>
      {selected && (
        <GitGraphDetails
          key={selected.id}
          client={client}
          commit={selected}
          expectedHead={expectedHead}
          onChanged={reload}
        />
      )}
    </div>
  )
}

export default function GitGraphTab({
  client,
  repositoryLabel
}: {
  client: ScmClient
  repositoryLabel: string
}): React.JSX.Element {
  const [refs, setRefs] = useState<GitHistoryItemRef[]>()
  const [refName, setRefName] = useState('')
  const [revision, setRevision] = useState(0)
  const allRefs = translate('scmGraph.allRefs', 'All refs')
  const refGroups = {
    branches: translate('scmGraph.branches', 'Branches'),
    'remote branches': translate('scmGraph.remoteBranches', 'Remote branches'),
    tags: translate('scmGraph.tags', 'Tags'),
    commits: translate('scmGraph.commits', 'Commits')
  }
  return (
    <section className="flex h-full min-h-0 flex-col bg-background" data-testid="git-graph-tab">
      <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-1.5">
        <GitBranch className="size-4 shrink-0" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={repositoryLabel}>
          {translate('scmGraph.repositoryTitle', 'Git Graph · {{repository}}', {
            repository: repositoryLabel
          })}
        </h2>
        {refs && (
          <ScmOptionPicker
            label={refName ? (refs.find((ref) => ref.id === refName)?.name ?? refName) : allRefs}
            ariaLabel={translate('scmGraph.filterByRef', 'Filter Git Graph by ref')}
            options={[
              { value: '', label: allRefs },
              ...refs.map((ref) => ({
                value: ref.id,
                label: ref.name,
                group: ref.category && refGroups[ref.category]
              }))
            ]}
            onSelect={setRefName}
          />
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={translate('scmGraph.refreshGraph', 'Refresh Git Graph')}
          onClick={() => setRevision((current) => current + 1)}
        >
          <RefreshCw />
        </Button>
      </div>
      {refs === undefined && (
        <span className="sr-only">
          {translate(
            'scmGraph.oldHostHistory',
            'Only current-branch history is available on older hosts.'
          )}
        </span>
      )}
      <GitGraphHistory
        key={`${refName}:${revision}`}
        client={client}
        refName={refName}
        onRefs={setRefs}
      />
    </section>
  )
}
