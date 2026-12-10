import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { callOneOffRun, oneOffTargetForHost } from '@/fork-workstreams/one-off-run-client'
import { readOneOffRunModalData } from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findWorktreeById } from '@/store/slices/worktree-helpers'
import { inferPipelineIssueKind } from '../../../../shared/fork-workstreams/pipeline-tracker-kind'
import type {
  WorkstreamOneOffPreflightResult,
  WorkstreamOneOffStartParams
} from '../../../../shared/fork-workstreams/one-off-run-contract'
import type { PipelineLibraryEntry } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import {
  ActiveRunNote,
  DirtyFilesNote,
  InWorkstreamNote,
  LiveAgentNote,
  RaceLostNote
} from './run-pipeline-dialog-notes'
import { RunPipelineOptions } from './run-pipeline-options'
import {
  KNOWN_REFUSAL_REASONS,
  readFailureReason,
  resolvePipelinePreselection,
  trackerFromWorktree,
  unavailableReason,
  type PreflightPipeline
} from './run-pipeline-preselection'

type PreflightState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; data: WorkstreamOneOffPreflightResult }

function PipelineSelect({
  pipelines,
  library,
  value,
  labelFor,
  onValueChange
}: {
  pipelines: readonly PreflightPipeline[]
  library: readonly PipelineLibraryEntry[]
  value: string
  labelFor: (pipeline: PreflightPipeline) => string
  onValueChange: (value: string) => void
}): React.JSX.Element {
  const label = translate(
    'components.fork-workstreams.one-off-dialogs.run.pipelineLabel',
    'Pipeline'
  )
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor="run-pipeline-select" className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger
          id="run-pipeline-select"
          data-testid="run-pipeline-select"
          aria-label={label}
          className="w-full"
        >
          <SelectValue
            placeholder={translate(
              'components.fork-workstreams.one-off-dialogs.run.pipelinePlaceholder',
              'Select a pipeline'
            )}
          />
        </SelectTrigger>
        <SelectContent>
          {pipelines.map((pipeline) => {
            if (pipeline.available) {
              return (
                <SelectItem key={pipeline.id} value={pipeline.id}>
                  {labelFor(pipeline)}
                </SelectItem>
              )
            }
            const reason = unavailableReason(pipeline, library)
            return (
              <Tooltip key={pipeline.id}>
                <TooltipTrigger asChild>
                  <div data-testid={`run-pipeline-option-disabled-${pipeline.id}`}>
                    <SelectItem value={pipeline.id} disabled title={reason}>
                      {translate(
                        'components.fork-workstreams.one-off-dialogs.run.unavailableOption',
                        '{{name}} · {{reason}}',
                        { name: pipeline.name, reason }
                      )}
                    </SelectItem>
                  </div>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={4}>
                  {reason}
                </TooltipContent>
              </Tooltip>
            )
          })}
        </SelectContent>
      </Select>
    </div>
  )
}

/** Starts a one-off pipeline run on one worktree or folder, after checking what the run would touch. */
export default function RunPipelineDialog(): React.JSX.Element | null {
  const modalData = useAppStore((s) => s.modalData)
  const closeModal = useAppStore((s) => s.closeModal)
  const openWorkstreamDashboard = useAppStore((s) => s.openWorkstreamDashboard)
  const workstreamsById = useAppStore((s) => s.workstreamsById)
  const run = useMemo(() => readOneOffRunModalData(modalData), [modalData])
  const worktree = useAppStore((s) =>
    run ? findWorktreeById(s.worktreesByRepo, run.worktreeId) : undefined
  )
  const library = useAppStore((s) => s.pipelines)
  const hydratePipelines = useAppStore((s) => s.hydratePipelines)
  const pipelinesHydrated = useAppStore((s) => s.pipelinesHydrated)

  const [preflight, setPreflight] = useState<PreflightState>({ status: 'loading' })
  const [pickedPipelineId, setPickedPipelineId] = useState<string | undefined>(undefined)
  const [pickedStartStageId, setPickedStartStageId] = useState('')
  const [pick, setPick] = useState<AgentLaunchPick>({ agent: null })
  const [goal, setGoal] = useState('')
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [lastPipelineId, setLastPipelineId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [raceLostMessage, setRaceLostMessage] = useState<string | null>(null)

  const hostId = run?.hostId ?? null
  const workspaceKey = run?.workspaceKey ?? null
  const hostTarget = useMemo(() => (hostId === null ? null : oneOffTargetForHost(hostId)), [hostId])
  const agentTarget = useMemo<AgentDetectionTarget>(
    () =>
      hostTarget?.environmentId
        ? { kind: 'runtime', environmentId: hostTarget.environmentId }
        : { kind: 'local' },
    [hostTarget]
  )
  const pickedAgent = isTuiAgent(pick.agent) ? pick.agent : null

  const loadPreflight = useCallback(async (): Promise<WorkstreamOneOffPreflightResult | null> => {
    if (hostId === null || workspaceKey === null) {
      return null
    }
    try {
      return await callOneOffRun(oneOffTargetForHost(hostId), 'workstream.oneOffPreflight', {
        workspaceKey,
        hostId
      })
    } catch {
      return null
    }
  }, [hostId, workspaceKey])

  useEffect(() => {
    let cancelled = false
    setPreflight({ status: 'loading' })
    void loadPreflight().then((data) => {
      if (!cancelled) {
        setPreflight(data ? { status: 'ready', data } : { status: 'error' })
      }
    })
    return () => {
      cancelled = true
    }
  }, [loadPreflight])

  useEffect(() => {
    if (!pipelinesHydrated) {
      void hydratePipelines()
    }
  }, [pipelinesHydrated, hydratePipelines])

  useEffect(() => {
    let cancelled = false
    void window.api.ui
      .get()
      .then((ui) => {
        if (!cancelled) {
          setLastPipelineId(ui.lastOneOffPipelineId ?? null)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const tracker = useMemo(() => trackerFromWorktree(worktree), [worktree])
  const issueKind = useMemo(
    () => (tracker ? inferPipelineIssueKind({ provider: tracker.provider }) : null),
    [tracker]
  )
  const pipelines = preflight.status === 'ready' ? preflight.data.pipelines : []
  const { selectedId, preselection } = useMemo(
    () =>
      resolvePipelinePreselection({
        pickedPipelineId,
        pipelines,
        library,
        issueKind,
        lastPipelineId
      }),
    [pickedPipelineId, pipelines, library, issueKind, lastPipelineId]
  )

  const selectedPipeline = pipelines.find((pipeline) => pipeline.id === selectedId) ?? null
  const stages = selectedPipeline?.stages ?? []
  const startStageId = stages.some((stage) => stage.id === pickedStartStageId)
    ? pickedStartStageId
    : (stages[0]?.id ?? '')

  if (!run) {
    return null
  }

  const data = preflight.status === 'ready' ? preflight.data : null
  const workspaceLabel = data?.workspaceLabel ?? worktree?.displayName ?? ''
  const refusedByRun = data?.activeRun ?? null
  const refusedByWorkstream = data?.otherWorkstream ?? null
  const goalReady = goal.trim() !== '' || tracker !== null
  const canRun =
    data !== null &&
    refusedByRun === null &&
    refusedByWorkstream === null &&
    selectedPipeline !== null &&
    goalReady &&
    !submitting

  const labelFor = (pipeline: PreflightPipeline): string => {
    if (pipeline.id === selectedId && preselection === 'issue' && tracker) {
      return translate(
        'components.fork-workstreams.one-off-dialogs.run.fromIssue',
        '{{name}} (from linked issue {{key}})',
        { name: pipeline.name, key: tracker.key }
      )
    }
    if (pipeline.id === selectedId && preselection === 'last') {
      return translate(
        'components.fork-workstreams.one-off-dialogs.run.lastUsed',
        '{{name}} (last used)',
        {
          name: pipeline.name
        }
      )
    }
    return pipeline.name
  }

  const openRun = (workstreamId: string): void => {
    closeModal()
    openWorkstreamDashboard(workstreamId)
  }

  const describeRaceLoss = async (): Promise<void> => {
    const latest = await loadPreflight()
    if (latest === null) {
      setStartError(
        translate(
          'components.fork-workstreams.one-off-dialogs.run.startFailed',
          'Couldn’t start the run. Try again.'
        )
      )
      return
    }
    setPreflight({ status: 'ready', data: latest })
    if (latest.activeRun === null) {
      return
    }
    const record = workstreamsById[latest.activeRun.workstreamId]
    const pipelineName = record?.pipelineRun?.definition.name ?? latest.activeRun.name
    setRaceLostMessage(
      record?.oneOff?.startedBy.kind === 'agent'
        ? translate(
            'components.fork-workstreams.one-off-dialogs.run.raceLostAgent',
            'Couldn’t start: an agent started the {{pipeline}} pipeline on this worktree a moment ago.',
            { pipeline: pipelineName }
          )
        : translate(
            'components.fork-workstreams.one-off-dialogs.run.raceLost',
            'Couldn’t start: the {{pipeline}} pipeline is already running on this worktree.',
            { pipeline: pipelineName }
          )
    )
  }

  const start = async (): Promise<void> => {
    if (!canRun || selectedPipeline === null) {
      return
    }
    setSubmitting(true)
    setStartError(null)
    setRaceLostMessage(null)
    const params: WorkstreamOneOffStartParams = {
      workspaceKey: run.workspaceKey,
      hostId: run.hostId,
      pipelineId: selectedPipeline.id,
      ...(goal.trim() !== '' ? { goal: goal.trim() } : {}),
      ...(tracker ? { tracker } : {}),
      ...(startStageId !== '' && startStageId !== stages[0]?.id ? { startStageId } : {}),
      ...(pickedAgent ? { orchestratorAgent: pickedAgent } : {})
    }
    try {
      await callOneOffRun(oneOffTargetForHost(run.hostId), 'workstream.oneOffStart', params)
    } catch (error) {
      setSubmitting(false)
      const reason = readFailureReason(error)
      if (reason !== null && KNOWN_REFUSAL_REASONS.includes(reason)) {
        await describeRaceLoss()
        return
      }
      setStartError(
        error instanceof Error && error.message !== ''
          ? error.message
          : translate(
              'components.fork-workstreams.one-off-dialogs.run.startFailed',
              'Couldn’t start the run. Try again.'
            )
      )
      return
    }
    void window.api.ui.set({ lastOneOffPipelineId: selectedPipeline.id }).catch(() => {})
    closeModal()
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeModal())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.fork-workstreams.one-off-dialogs.run.title',
              'Run pipeline on {{name}}',
              { name: workspaceLabel }
            )}
          </DialogTitle>
          <DialogDescription>
            {data?.isFolder
              ? translate(
                  'components.fork-workstreams.one-off-dialogs.run.subtitleFolder',
                  'Folder workspace. Pipelines whose gates need git are unavailable.'
                )
              : translate(
                  'components.fork-workstreams.one-off-dialogs.run.subtitle',
                  'Stages work in this worktree.'
                )}
          </DialogDescription>
        </DialogHeader>

        {preflight.status === 'loading' ? (
          <p role="status" className="text-xs text-muted-foreground">
            {translate(
              'components.fork-workstreams.one-off-dialogs.run.loading',
              'Checking this worktree…'
            )}
          </p>
        ) : null}
        {preflight.status === 'error' ? (
          <p role="alert" className="text-xs text-destructive">
            {translate(
              'components.fork-workstreams.one-off-dialogs.run.preflightFailed',
              'Couldn’t check this worktree. Close and try again.'
            )}
          </p>
        ) : null}

        {data ? (
          <div className="space-y-3">
            {refusedByRun && !raceLostMessage ? (
              <ActiveRunNote activeRun={refusedByRun} onOpenRun={openRun} />
            ) : null}
            {refusedByWorkstream ? (
              <InWorkstreamNote otherWorkstream={refusedByWorkstream} />
            ) : null}

            <PipelineSelect
              pipelines={pipelines}
              library={library}
              value={selectedId}
              labelFor={labelFor}
              onValueChange={setPickedPipelineId}
            />

            <div className="min-w-0 space-y-1.5">
              <label
                htmlFor="run-pipeline-goal"
                className="text-xs font-medium text-muted-foreground"
              >
                {translate('components.fork-workstreams.one-off-dialogs.run.goalLabel', 'Goal')}
              </label>
              <Textarea
                id="run-pipeline-goal"
                data-testid="run-pipeline-goal"
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder={translate(
                  'components.fork-workstreams.one-off-dialogs.run.goalPlaceholder',
                  'What should this run get done?'
                )}
              />
              {tracker ? (
                <p className="truncate text-[11px] text-muted-foreground">
                  {translate(
                    'components.fork-workstreams.one-off-dialogs.run.linkedIssue',
                    'Linked issue {{key}}: {{title}}',
                    { key: tracker.key, title: tracker.title }
                  )}
                </p>
              ) : null}
            </div>

            <RunPipelineOptions
              open={optionsOpen}
              onOpenChange={setOptionsOpen}
              stages={stages}
              startStageId={startStageId}
              onStartStageChange={setPickedStartStageId}
              pick={pick}
              onPickChange={setPick}
              agentTarget={agentTarget}
            />

            <DirtyFilesNote files={data.isFolder ? [] : data.dirtyFiles} />

            <LiveAgentNote sessions={data.liveAgentSessions} />

            {raceLostMessage ? (
              <RaceLostNote
                message={raceLostMessage}
                activeRun={data.activeRun}
                onOpenRun={openRun}
              />
            ) : null}
            {startError ? (
              <p role="alert" className="text-xs text-destructive">
                {startError}
              </p>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="items-center">
          {data && !goalReady ? (
            <span className="mr-auto text-xs text-muted-foreground">
              {translate(
                'components.fork-workstreams.one-off-dialogs.run.goalRequired',
                'Add a goal to run'
              )}
            </span>
          ) : null}
          <Button type="button" variant="outline" onClick={closeModal}>
            {translate('components.fork-workstreams.one-off-dialogs.run.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            disabled={!canRun}
            data-testid="run-pipeline-confirm"
            onClick={() => void start()}
          >
            {submitting
              ? translate('components.fork-workstreams.one-off-dialogs.run.starting', 'Starting…')
              : translate('components.fork-workstreams.one-off-dialogs.run.run', 'Run')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
