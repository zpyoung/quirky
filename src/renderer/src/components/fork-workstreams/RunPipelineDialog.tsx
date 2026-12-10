import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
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
import AgentCombobox from '@/components/agent/AgentCombobox'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { callOneOffRun, oneOffTargetForHost } from '@/fork-workstreams/one-off-run-client'
import { readOneOffRunModalData } from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { useAppStore } from '@/store'
import { findWorktreeById } from '@/store/slices/worktree-helpers'
import { inferPipelineIssueKind } from '../../../../shared/fork-workstreams/pipeline-tracker-kind'
import type {
  WorkstreamOneOffPreflightResult,
  WorkstreamOneOffStartParams
} from '../../../../shared/fork-workstreams/one-off-run-contract'
import type { PipelineLibraryEntry } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { TrackerRef } from '../../../../shared/fork-workstreams/workstream-types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  DEFAULT_DISABLED_TUI_AGENTS,
  filterEnabledTuiAgents
} from '../../../../shared/tui-agent-selection'
import type { Worktree } from '../../../../shared/worktree/types'
import { NONE_PIPELINE_OPTION, resolvePipelineSelection } from './ChangePipelineDialog'

type PreflightState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; data: WorkstreamOneOffPreflightResult }

type PreflightPipeline = WorkstreamOneOffPreflightResult['pipelines'][number]

const DIRTY_FILE_PREVIEW_LIMIT = 8
const KNOWN_REFUSAL_REASONS = ['one_off_run_active', 'workspace_in_other_workstream']

function trackerFromWorktree(worktree: Worktree | undefined): TrackerRef | null {
  const item = worktree?.linkedWorkItem
  if (!item || item.type !== 'issue') {
    return null
  }
  return {
    provider: item.provider,
    key: item.jiraIdentifier ?? item.linearIdentifier ?? `#${item.number}`,
    url: item.url,
    title: item.title
  }
}

function readFailureReason(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) {
    return null
  }
  const data: unknown = Reflect.get(error, 'data')
  const dataReason = typeof data === 'object' && data !== null ? Reflect.get(data, 'reason') : null
  if (typeof dataReason === 'string') {
    return dataReason
  }
  const code: unknown = Reflect.get(error, 'code')
  if (typeof code === 'string' && KNOWN_REFUSAL_REASONS.includes(code)) {
    return code
  }
  const message: unknown = Reflect.get(error, 'message')
  return typeof message === 'string'
    ? (KNOWN_REFUSAL_REASONS.find((reason) => message.includes(reason)) ?? null)
    : null
}

function unavailableReason(
  pipeline: PreflightPipeline,
  library: readonly PipelineLibraryEntry[]
): string {
  if (pipeline.reason === 'invalid') {
    return translate(
      'components.fork-workstreams.one-off-dialogs.run.reasonInvalid',
      'Fix this pipeline in Settings › Pipelines'
    )
  }
  const usesBaseCheck =
    library
      .find((entry) => entry.id === pipeline.id)
      ?.definition?.stages.some(
        (stage) => stage.gate.kind === 'evidence' && stage.gate.check === 'fails-at-base-passes-now'
      ) ?? false
  return usesBaseCheck
    ? translate(
        'components.fork-workstreams.one-off-dialogs.run.reasonNeedsGitBase',
        'needs git (base-commit check)'
      )
    : translate(
        'components.fork-workstreams.one-off-dialogs.run.reasonNeedsGitPr',
        'needs git (draft PR gate)'
      )
}

function useOrchestratorAgents(pickedAgent: TuiAgent | null, target: AgentDetectionTarget) {
  const { detectedIds } = useDetectedAgents(target)
  const defaultAgent = useAppStore((s) => s.settings?.defaultTuiAgent ?? null)
  const disabledAgents = useAppStore(
    (s) => s.settings?.disabledTuiAgents ?? DEFAULT_DISABLED_TUI_AGENTS
  )
  const enabled = detectedIds ? filterEnabledTuiAgents(detectedIds, disabledAgents) : []
  const agents = getAgentCatalog()
    .filter((entry) => enabled.includes(entry.id))
    .sort((a, b) => Number(b.id === defaultAgent) - Number(a.id === defaultAgent))
  const agent =
    pickedAgent ??
    (defaultAgent && defaultAgent !== 'blank' && agents.some((entry) => entry.id === defaultAgent)
      ? defaultAgent
      : (agents[0]?.id ?? null))
  return { agents, defaultAgent, agent }
}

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

function DirtyFilesNote({ files }: { files: readonly string[] }): React.JSX.Element {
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
  const [pickedAgent, setPickedAgent] = useState<TuiAgent | null>(null)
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
  const { agents, defaultAgent, agent } = useOrchestratorAgents(pickedAgent, agentTarget)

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
  const availableIds = useMemo(
    () => new Set(pipelines.filter((pipeline) => pipeline.available).map((p) => p.id)),
    [pipelines]
  )

  const { selectedId, preselection } = useMemo(() => {
    if (pickedPipelineId !== undefined && availableIds.has(pickedPipelineId)) {
      return { selectedId: pickedPipelineId, preselection: null }
    }
    const availableEntries = library.filter((entry) => availableIds.has(entry.id))
    const fromIssue = resolvePipelineSelection(availableEntries, undefined, issueKind).value
    if (fromIssue !== NONE_PIPELINE_OPTION) {
      return { selectedId: fromIssue, preselection: 'issue' as const }
    }
    if (lastPipelineId !== null && availableIds.has(lastPipelineId)) {
      return { selectedId: lastPipelineId, preselection: 'last' as const }
    }
    const first = pipelines.find((pipeline) => pipeline.available)
    return { selectedId: first?.id ?? '', preselection: null }
  }, [pickedPipelineId, availableIds, library, issueKind, lastPipelineId, pipelines])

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
              <Notice testId="run-pipeline-active-run" role="status">
                <p>
                  {translate(
                    'components.fork-workstreams.one-off-dialogs.run.activeRun',
                    '{{name}} is already running here.',
                    { name: refusedByRun.name }
                  )}
                </p>
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 text-xs"
                  onClick={() => openRun(refusedByRun.workstreamId)}
                >
                  {translate(
                    'components.fork-workstreams.one-off-dialogs.run.openThatRun',
                    'Open that run'
                  )}
                </Button>
              </Notice>
            ) : null}
            {refusedByWorkstream ? (
              <Notice testId="run-pipeline-in-workstream" role="status">
                <p>
                  {translate(
                    'components.fork-workstreams.one-off-dialogs.run.inWorkstream',
                    'In workstream {{name}}. Use its pipeline instead.',
                    { name: refusedByWorkstream.name }
                  )}
                </p>
              </Notice>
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

            <Collapsible open={optionsOpen} onOpenChange={setOptionsOpen}>
              <CollapsibleTrigger variant="row" data-testid="run-pipeline-options">
                {translate('components.fork-workstreams.one-off-dialogs.run.options', 'Options')}
                <ChevronRight
                  className="size-3.5 transition-transform group-data-[state=open]:rotate-90"
                  aria-hidden="true"
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 pt-1">
                <div className="min-w-0 space-y-1.5">
                  <label
                    htmlFor="run-pipeline-start-stage"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {translate(
                      'components.fork-workstreams.one-off-dialogs.run.startStage',
                      'Start at stage'
                    )}
                  </label>
                  <Select value={startStageId} onValueChange={setPickedStartStageId}>
                    <SelectTrigger
                      id="run-pipeline-start-stage"
                      data-testid="run-pipeline-start-stage"
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {stages.map((stage, index) => (
                        <SelectItem key={stage.id} value={stage.id}>
                          {`${index + 1} · ${stage.name}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {translate(
                      'components.fork-workstreams.one-off-dialogs.run.orchestrator',
                      'Orchestrator'
                    )}
                  </label>
                  <AgentCombobox
                    agents={agents}
                    value={agent}
                    onValueChange={setPickedAgent}
                    defaultAgent={defaultAgent}
                    allowBlankTerminal={false}
                    triggerClassName="h-9 w-full min-w-0 border-input text-sm focus:border-ring focus:ring-[3px] focus:ring-ring/50"
                    allowNarrowTrigger
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>

            <DirtyFilesNote files={data.isFolder ? [] : data.dirtyFiles} />

            {data.liveAgentSessions.length > 0 ? (
              <Notice testId="run-pipeline-busy-warning" role="status">
                <p>
                  {data.liveAgentSessions.length === 1
                    ? translate(
                        'components.fork-workstreams.one-off-dialogs.run.liveAgentOne',
                        'A {{label}} session is active in this worktree. Stage agents will edit the same files while it works.',
                        { label: data.liveAgentSessions[0]?.label ?? '' }
                      )
                    : translate(
                        'components.fork-workstreams.one-off-dialogs.run.liveAgentMany',
                        '{{count}} agent sessions are active in this worktree. Stage agents will edit the same files while they work.',
                        { count: data.liveAgentSessions.length }
                      )}
                </p>
              </Notice>
            ) : null}

            {raceLostMessage ? (
              <Notice testId="run-pipeline-race-lost" role="alert">
                <p>{raceLostMessage}</p>
                {data.activeRun ? (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto p-0 text-xs"
                    onClick={() => data.activeRun && openRun(data.activeRun.workstreamId)}
                  >
                    {translate(
                      'components.fork-workstreams.one-off-dialogs.run.openThatRun',
                      'Open that run'
                    )}
                  </Button>
                ) : null}
              </Notice>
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
