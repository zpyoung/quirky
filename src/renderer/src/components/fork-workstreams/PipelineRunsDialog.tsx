import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { callOneOffRun, oneOffTargetForHost } from '@/fork-workstreams/one-off-run-client'
import {
  getWorkstreamsBridge,
  readRuntimeWorkstream
} from '@/fork-workstreams/workstreams-bridge-access'
import { readOneOffRunModalData } from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findWorktreeById } from '@/store/slices/worktree-helpers'
import type {
  Workstream,
  WorkstreamSummary
} from '../../../../shared/fork-workstreams/workstream-types'
import { OneOffRunDetails, oneOffOutcomeLabel, oneOffPipelineName } from './OneOffRunDetails'

type ListState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; runs: WorkstreamSummary[] }

async function readRunRecord(hostId: string, id: string): Promise<Workstream> {
  const target = oneOffTargetForHost(hostId)
  if (target.unresolved) {
    throw new Error('The run host is unresolved')
  }
  if (target.environmentId !== null) {
    return (await readRuntimeWorkstream(target.environmentId, id)).workstream
  }
  const bridge = getWorkstreamsBridge()
  if (bridge === null) {
    throw new Error('The workstreams bridge is unavailable')
  }
  return (await bridge.get({ id })).workstream
}

function stagesReached(record: Workstream | undefined): { reached: number; total: number } | null {
  const run = record?.pipelineRun
  if (!run) {
    return null
  }
  const states = run.definition.stages.map((stage) => run.stages[stage.id])
  return {
    reached: states.filter((state) => state !== undefined && state.status !== 'waiting').length,
    total: states.length
  }
}

function starterLabel(run: WorkstreamSummary): string {
  const starter = run.oneOff?.startedBy
  if (starter?.kind !== 'agent') {
    return translate('components.fork-workstreams.one-off-dialogs.runs.starterUser', 'you')
  }
  return starter.label
    ? translate(
        'components.fork-workstreams.one-off-dialogs.runs.starterAgent',
        'started by {{label}}',
        { label: starter.label }
      )
    : translate(
        'components.fork-workstreams.one-off-dialogs.runs.starterAgentUnnamed',
        'started by an agent'
      )
}

function RunRow({
  run,
  record,
  onOpen
}: {
  run: WorkstreamSummary
  record: Workstream | undefined
  onOpen: () => void
}): React.JSX.Element {
  const progress = stagesReached(record)
  const prUrl = run.oneOff?.prUrl ?? null
  const startedAt = run.oneOff?.startedAt
  const meta = [
    startedAt
      ? new Date(startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : null,
    starterLabel(run),
    progress
      ? translate(
          'components.fork-workstreams.one-off-dialogs.runs.stagesReached',
          '{{reached}} of {{total}} stages',
          progress
        )
      : null
  ].filter((part): part is string => part !== null)
  return (
    <li
      data-testid={`pipeline-run-row-${run.id}`}
      className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="min-w-0 truncate font-medium">{oneOffPipelineName(run)}</span>
          <Badge variant="outline">{oneOffOutcomeLabel(run.oneOff?.outcome ?? null)}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {meta.join(' · ')}
          {prUrl ? (
            <>
              {' · '}
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-xs"
                onClick={() => void window.api.shell.openUrl(prUrl)}
              >
                {translate('components.fork-workstreams.one-off-dialogs.runs.prLink', 'PR')}
              </Button>
            </>
          ) : null}
        </p>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onOpen}>
        {translate('components.fork-workstreams.one-off-dialogs.runs.open', 'Open')}
      </Button>
    </li>
  )
}

/** Lists a worktree's one-off runs, newest first; an archived run opens a read-only details view. */
export default function PipelineRunsDialog(): React.JSX.Element | null {
  const modalData = useAppStore((s) => s.modalData)
  const closeModal = useAppStore((s) => s.closeModal)
  const openModal = useAppStore((s) => s.openModal)
  const openWorkstreamDashboard = useAppStore((s) => s.openWorkstreamDashboard)
  const workstreamsById = useAppStore((s) => s.workstreamsById)
  const run = useMemo(() => readOneOffRunModalData(modalData), [modalData])
  const worktree = useAppStore((s) =>
    run ? findWorktreeById(s.worktreesByRepo, run.worktreeId) : undefined
  )
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [records, setRecords] = useState<Record<string, Workstream>>({})
  const [detailsId, setDetailsId] = useState<string | null>(null)
  const [detailsFailed, setDetailsFailed] = useState(false)

  const hostId = run?.hostId ?? null
  const workspaceKey = run?.workspaceKey ?? null

  const loadRecord = useCallback(
    async (id: string): Promise<void> => {
      if (hostId === null) {
        return
      }
      const record = await readRunRecord(hostId, id)
      setRecords((current) => ({ ...current, [id]: record }))
    },
    [hostId]
  )

  const loadList = useCallback(async (): Promise<void> => {
    if (hostId === null || workspaceKey === null) {
      return
    }
    setList({ status: 'loading' })
    try {
      const { runs } = await callOneOffRun(oneOffTargetForHost(hostId), 'workstream.oneOffList', {
        workspaceKey,
        hostId,
        includeActive: true
      })
      const newestFirst = [...runs].sort((a, b) =>
        (b.oneOff?.startedAt ?? '').localeCompare(a.oneOff?.startedAt ?? '')
      )
      setList({ status: 'ready', runs: newestFirst })
      await Promise.allSettled(newestFirst.map((entry) => loadRecord(entry.id)))
    } catch {
      setList({ status: 'error' })
    }
  }, [hostId, workspaceKey, loadRecord])

  useEffect(() => {
    void loadList()
  }, [loadList])

  if (!run) {
    return null
  }

  const openRun = (entry: WorkstreamSummary): void => {
    if (entry.archivedAt === null) {
      closeModal()
      openWorkstreamDashboard(entry.id)
      return
    }
    setDetailsId(entry.id)
    setDetailsFailed(false)
    if (records[entry.id] === undefined) {
      void loadRecord(entry.id).catch(() => setDetailsFailed(true))
    }
  }

  const name =
    worktree?.displayName ??
    (list.status === 'ready' ? list.runs[0]?.oneOff?.workspaceLabel : undefined) ??
    ''
  const detailsRecord = detailsId ? records[detailsId] : undefined

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeModal())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.fork-workstreams.one-off-dialogs.runs.title',
              'Pipeline runs · {{name}}',
              { name }
            )}
          </DialogTitle>
        </DialogHeader>

        {detailsId !== null && detailsRecord ? (
          <OneOffRunDetails workstream={detailsRecord} onBack={() => setDetailsId(null)} />
        ) : detailsId !== null ? (
          <div className="space-y-2">
            <p role={detailsFailed ? 'alert' : 'status'} className="text-xs text-muted-foreground">
              {detailsFailed
                ? translate(
                    'components.fork-workstreams.one-off-dialogs.runs.detailsFailed',
                    'Couldn’t load this run.'
                  )
                : translate(
                    'components.fork-workstreams.one-off-dialogs.runs.loading',
                    'Loading runs…'
                  )}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => setDetailsId(null)}>
              {translate(
                'components.fork-workstreams.one-off-dialogs.details.back',
                'Back to runs'
              )}
            </Button>
          </div>
        ) : list.status === 'loading' ? (
          <p role="status" className="text-xs text-muted-foreground">
            {translate('components.fork-workstreams.one-off-dialogs.runs.loading', 'Loading runs…')}
          </p>
        ) : list.status === 'error' ? (
          <div className="space-y-2">
            <p role="alert" className="text-xs text-destructive">
              {translate(
                'components.fork-workstreams.one-off-dialogs.runs.loadFailed',
                'Couldn’t load pipeline runs.'
              )}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void loadList()}>
              {translate('components.fork-workstreams.one-off-dialogs.runs.retry', 'Try again')}
            </Button>
          </div>
        ) : list.runs.length === 0 ? (
          <p data-testid="pipeline-runs-empty" className="text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.one-off-dialogs.runs.empty',
              'No pipeline has run on this worktree yet.'
            )}
          </p>
        ) : (
          <ul className="space-y-2">
            {list.runs.map((entry) => (
              <RunRow
                key={entry.id}
                run={entry}
                record={records[entry.id] ?? workstreamsById[entry.id]}
                onOpen={() => openRun(entry)}
              />
            ))}
          </ul>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeModal}>
            {translate('components.fork-workstreams.one-off-dialogs.runs.close', 'Close')}
          </Button>
          {list.status === 'ready' && list.runs.length === 0 ? (
            <Button
              type="button"
              data-testid="pipeline-runs-run-pipeline"
              onClick={() => openModal('run-pipeline', run)}
            >
              {translate(
                'components.fork-workstreams.one-off-dialogs.runs.runPipeline',
                'Run pipeline…'
              )}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
