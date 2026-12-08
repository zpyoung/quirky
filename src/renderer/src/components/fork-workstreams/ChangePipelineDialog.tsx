import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  selectWorkstreamHomeHostId,
  selectWorkstreamPipelinesCapable
} from '@/fork-workstreams/workstream-selectors'
import { getWorkstreamsBridge } from '@/fork-workstreams/workstreams-bridge-access'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { PipelineLibraryEntry } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import type { IssueKind } from '../../../../shared/issues/issue-types'
/** Resolves the selected pipeline id + entry from a user pick or an inferred issue kind default. */
export function resolvePipelineSelection(
  pipelines: readonly PipelineLibraryEntry[],
  pickedPipelineId: string | undefined,
  inferredKind: IssueKind | null
): { value: string; entry: PipelineLibraryEntry | null } {
  const defaultId = inferredKind
    ? (pipelines.find((e) => e.valid && e.definition?.defaultFor.includes(inferredKind))?.id ??
      NONE_PIPELINE_OPTION)
    : NONE_PIPELINE_OPTION
  let value = defaultId
  if (pickedPipelineId === NONE_PIPELINE_OPTION) {
    value = NONE_PIPELINE_OPTION
  } else if (pickedPipelineId !== undefined) {
    const chosen = pipelines.find((e) => e.id === pickedPipelineId)
    if (chosen?.valid) {
      value = chosen.id
    }
  }
  const entry =
    value === NONE_PIPELINE_OPTION
      ? null
      : (pipelines.find((e) => e.id === value && e.valid) ?? null)
  return { value, entry }
}

function countRunningSessionsAndOpenDecisions(workstream: Workstream): {
  runningSessions: number
  openDecisions: number
} {
  const run = workstream.pipelineRun
  if (!run) {
    return { runningSessions: 0, openDecisions: 0 }
  }
  let runningSessions = 0
  if (run.status === 'running') {
    for (const stageState of Object.values(run.stages)) {
      for (const session of stageState.sessions) {
        if (session.endedAt === null) {
          runningSessions += 1
        }
      }
    }
  }
  const openDecisions = (workstream.decisions ?? []).filter(
    (d) => d.state !== 'settled' && d.stage?.pipelineRunId === run.id
  ).length
  return { runningSessions, openDecisions }
}

const EMPTY_PIPELINES: readonly PipelineLibraryEntry[] = []
export const NONE_PIPELINE_OPTION = '__none__'

/** Loads profile pipelines from the store (or bridge fallback in isolated renders) when capable. */
export function useHydratedPipelines(pipelinesCapable: boolean): readonly PipelineLibraryEntry[] {
  const storePipelines = useAppStore((s) => s.pipelines ?? EMPTY_PIPELINES)
  const storeHydrated = useAppStore((s) => s.pipelinesHydrated ?? false)
  const hydratePipelines = useAppStore((s) => s.hydratePipelines)
  const [fallback, setFallback] = useState<readonly PipelineLibraryEntry[] | null>(null)

  useEffect(() => {
    if (!pipelinesCapable || storeHydrated) {
      return
    }
    if (typeof hydratePipelines === 'function') {
      void hydratePipelines()
      return
    }
    const bridge = getWorkstreamsBridge()
    if (!bridge || typeof bridge.pipelineList !== 'function') {
      return
    }
    let cancelled = false
    void bridge
      .pipelineList({})
      .then(({ pipelines }) => {
        if (!cancelled) {
          setFallback(pipelines)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [pipelinesCapable, hydratePipelines, storeHydrated])

  return fallback ?? storePipelines
}

/** Shared pipeline Select with invalid-pipeline tooltips and optional None + stage preview row. */
export function PipelinePicker({
  id,
  triggerTestId,
  label,
  placeholder,
  pipelines,
  value,
  onValueChange,
  inferredKind,
  allowNone,
  showStagePreview
}: {
  id: string
  triggerTestId: string
  label: string
  placeholder?: string
  pipelines: readonly PipelineLibraryEntry[]
  value: string
  onValueChange: (value: string) => void
  inferredKind?: IssueKind | null
  allowNone?: boolean
  showStagePreview?: boolean
}): React.JSX.Element {
  const selected =
    value === NONE_PIPELINE_OPTION
      ? null
      : (pipelines.find((entry) => entry.id === value && entry.valid) ?? null)

  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger id={id} data-testid={triggerTestId} aria-label={label} className="w-full">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {pipelines.map((entry) => {
            const displayName = entry.definition?.name ?? entry.id
            if (!entry.valid) {
              const errorMessage =
                entry.issues.map((issue) => issue.message).join(' · ') ||
                translate(
                  'components.fork-workstreams.pipelines.newWorkstream.invalidDisabled',
                  '{{name}} (invalid)',
                  { name: displayName }
                )
              return (
                <Tooltip key={entry.id}>
                  <TooltipTrigger asChild>
                    <div data-testid={`pipeline-option-disabled-${entry.id}`}>
                      <SelectItem value={entry.id} disabled title={errorMessage}>
                        {translate(
                          'components.fork-workstreams.pipelines.newWorkstream.invalidDisabled',
                          '{{name}} (invalid)',
                          { name: displayName }
                        )}
                      </SelectItem>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="right" sideOffset={4}>
                    {errorMessage}
                  </TooltipContent>
                </Tooltip>
              )
            }
            const isDefault =
              inferredKind != null && entry.definition?.defaultFor.includes(inferredKind)
            return (
              <SelectItem key={entry.id} value={entry.id}>
                {isDefault
                  ? translate(
                      'components.fork-workstreams.pipelines.newWorkstream.defaultFor',
                      '{{name}} (default for {{kind}} issues)',
                      { name: displayName, kind: inferredKind }
                    )
                  : displayName}
              </SelectItem>
            )
          })}
          {allowNone ? (
            <SelectItem value={NONE_PIPELINE_OPTION}>
              {translate('components.fork-workstreams.pipelines.newWorkstream.none', 'None')}
            </SelectItem>
          ) : null}
        </SelectContent>
      </Select>
      {showStagePreview ? (
        selected?.definition ? (
          <div data-testid="pipeline-preview" className="flex flex-wrap items-center gap-1 pt-0.5">
            {selected.definition.stages.map((stage, index) => (
              <span key={stage.id} className="inline-flex items-center gap-1">
                {index > 0 ? (
                  <span aria-hidden="true" className="text-xs text-muted-foreground">
                    →
                  </span>
                ) : null}
                <Badge variant="outline">
                  {stage.rounds
                    ? translate(
                        'components.fork-workstreams.pipelines.newWorkstream.stageRoundBadge',
                        '{{name}} ×{{count}}',
                        { name: stage.name, count: stage.rounds.max }
                      )
                    : stage.name}
                </Badge>
              </span>
            ))}
          </div>
        ) : (
          <p data-testid="pipeline-preview" className="text-[11px] text-muted-foreground">
            {translate(
              'components.fork-workstreams.pipelines.newWorkstream.noneHint',
              'No pipeline. The orchestrator works as it does today. You can add one later from the dashboard.'
            )}
          </p>
        )
      ) : null}
    </div>
  )
}

/** Apply a pipeline to a running workstream or switch to another from a chosen start stage. */
export default function ChangePipelineDialog(): React.JSX.Element | null {
  const modalData = useAppStore((s) => s.modalData)
  const activeWorkstreamDashboardId = useAppStore((s) => s.activeWorkstreamDashboardId)
  const workstreamId =
    typeof modalData.workstreamId === 'string'
      ? modalData.workstreamId
      : activeWorkstreamDashboardId
  const workstream = useAppStore((s) =>
    workstreamId ? s.workstreamsById[workstreamId] : undefined
  )
  const closeModal = useAppStore((s) => s.closeModal)
  const runWorkstreamMutation = useAppStore((s) => s.runWorkstreamMutation)
  const homeHostId = useAppStore((s) =>
    workstream ? selectWorkstreamHomeHostId(s, workstream) : 'local'
  )
  const pipelinesCapable = useAppStore((s) => selectWorkstreamPipelinesCapable(s, homeHostId))
  const pipelines = useHydratedPipelines(pipelinesCapable)

  const [pickedPipelineId, setPickedPipelineId] = useState('')
  const [pickedStartStageId, setPickedStartStageId] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [applyFailed, setApplyFailed] = useState<string | null>(null)

  const validPipelines = useMemo(
    () => pipelines.filter((entry) => entry.valid && entry.definition !== null),
    [pipelines]
  )

  const selectedPipelineId = useMemo(() => {
    if (pickedPipelineId && validPipelines.some((entry) => entry.id === pickedPipelineId)) {
      return pickedPipelineId
    }
    const currentId = workstream?.pipelineRun?.pipelineId
    const alternative = validPipelines.find((entry) => entry.id !== currentId)
    return (alternative ?? validPipelines[0])?.id ?? ''
  }, [pickedPipelineId, validPipelines, workstream?.pipelineRun?.pipelineId])

  const selectedEntry = useMemo(
    () => validPipelines.find((entry) => entry.id === selectedPipelineId) ?? null,
    [validPipelines, selectedPipelineId]
  )
  const stages = useMemo(() => selectedEntry?.definition?.stages ?? [], [selectedEntry])

  const startStageId = useMemo(() => {
    if (pickedStartStageId && stages.some((stage) => stage.id === pickedStartStageId)) {
      return pickedStartStageId
    }
    return stages[0]?.id ?? ''
  }, [pickedStartStageId, stages])

  const startIndex = stages.findIndex((stage) => stage.id === startStageId)
  const priorStages = useMemo(
    () => (startIndex > 0 ? stages.slice(0, startIndex) : []),
    [stages, startIndex]
  )
  const startStage = startIndex !== -1 ? stages[startIndex] : null

  const { preservedNames, skippedNames, hasMissingInputs } = useMemo(() => {
    const existingRun = workstream?.pipelineRun
    const passedNames = new Set<string>()
    if (existingRun) {
      for (const oldStage of existingRun.definition.stages) {
        if (existingRun.stages[oldStage.id]?.status === 'passed') {
          passedNames.add(oldStage.name)
        }
      }
    }
    const preserved: string[] = []
    const skipped: string[] = []
    const skippedIds = new Set<string>()
    for (const stage of priorStages) {
      if (passedNames.has(stage.name)) {
        preserved.push(stage.name)
      } else {
        skipped.push(stage.name)
        skippedIds.add(stage.id)
      }
    }
    const missingInputs = Boolean(startStage?.inputs.some((input) => skippedIds.has(input.stageId)))
    return { preservedNames: preserved, skippedNames: skipped, hasMissingInputs: missingInputs }
  }, [priorStages, startStage, workstream?.pipelineRun])

  if (!workstream) {
    return null
  }

  const currentRun = workstream.pipelineRun ?? null
  const isRunning = currentRun?.status === 'running'
  const { runningSessions, openDecisions } = countRunningSessionsAndOpenDecisions(workstream)
  const showRunningWarning =
    isRunning && (runningSessions > 0 || openDecisions > 0 || currentRun.currentStageId !== null)

  const canApply = !submitting && Boolean(selectedPipelineId) && Boolean(startStageId)

  const apply = async (): Promise<void> => {
    if (!canApply) {
      return
    }
    setSubmitting(true)
    setApplyFailed(null)
    try {
      await (currentRun
        ? runWorkstreamMutation(workstream.id, 'pipelineSwitch', {
            id: workstream.id,
            pipelineId: selectedPipelineId,
            startStageId
          })
        : runWorkstreamMutation(workstream.id, 'pipelineApply', {
            id: workstream.id,
            pipelineId: selectedPipelineId,
            startStageId
          }))
      closeModal()
    } catch (error) {
      setApplyFailed(
        error instanceof Error
          ? error.message
          : translate(
              'components.fork-workstreams.pipelines.changeDialog.applyFailed',
              'Couldn’t update the pipeline. Try again.'
            )
      )
      setSubmitting(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeModal())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.fork-workstreams.pipelines.changeDialog.title',
              'Change pipeline'
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.fork-workstreams.pipelines.changeDialog.subtitle',
              '{{name}} · currently: {{current}}',
              {
                name: workstream.name,
                current:
                  currentRun?.definition.name ??
                  translate(
                    'components.fork-workstreams.pipelines.changeDialog.noPipeline',
                    'no pipeline'
                  )
              }
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <PipelinePicker
            id="change-pipeline-select"
            triggerTestId="change-pipeline-select"
            label={translate(
              'components.fork-workstreams.pipelines.changeDialog.pipelineLabel',
              'Pipeline'
            )}
            pipelines={pipelines}
            value={selectedPipelineId}
            onValueChange={setPickedPipelineId}
          />

          <div className="space-y-1.5">
            <label
              htmlFor="change-pipeline-start-stage"
              className="text-xs font-medium text-muted-foreground"
            >
              {translate(
                'components.fork-workstreams.pipelines.changeDialog.startAtLabel',
                'Start at'
              )}
            </label>
            <Select value={startStageId} onValueChange={setPickedStartStageId}>
              <SelectTrigger
                id="change-pipeline-start-stage"
                data-testid="change-pipeline-start-stage"
                aria-label={translate(
                  'components.fork-workstreams.pipelines.changeDialog.startAtLabel',
                  'Start at'
                )}
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {stages.map((stage) => (
                  <SelectItem key={stage.id} value={stage.id}>
                    {stage.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {selectedEntry?.definition ? (
            <div
              data-testid="change-pipeline-switch-note"
              className="space-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
            >
              {skippedNames.length > 0 ? (
                <p className="text-foreground">
                  {translate(
                    'components.fork-workstreams.pipelines.changeDialog.skippedStagesNote',
                    '{{stages}} will show as skipped by you.',
                    { stages: skippedNames.join(', ') }
                  )}
                </p>
              ) : startStage ? (
                <p className="text-foreground">
                  {translate(
                    'components.fork-workstreams.pipelines.changeDialog.startFreshNote',
                    'Starts at {{stage}}.',
                    { stage: startStage.name }
                  )}
                </p>
              ) : null}
              {preservedNames.length > 0 ? (
                <p>
                  {translate(
                    'components.fork-workstreams.pipelines.changeDialog.preservedStagesNote',
                    '{{stages}} already passed and will keep their passed state and handoff.',
                    { stages: preservedNames.join(', ') }
                  )}
                </p>
              ) : null}
              <p>
                {translate(
                  'components.fork-workstreams.pipelines.changeDialog.copyNote',
                  "The workstream keeps a copy of {{name}} as it is now; later edits to the file won't change it.",
                  { name: selectedEntry.definition.name }
                )}
              </p>
              {hasMissingInputs ? (
                <p>
                  {translate(
                    'components.fork-workstreams.pipelines.changeDialog.missingInputsNote',
                    'Inputs from skipped earlier stages will be noted for the orchestrator.'
                  )}
                </p>
              ) : null}
            </div>
          ) : null}

          {showRunningWarning ? (
            <div
              role="status"
              data-testid="change-pipeline-running-warning"
              className="flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-foreground"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {translate(
                  'components.fork-workstreams.pipelines.changeDialog.runningWarningSummary',
                  '{{sessions}}, and {{decisions}}.',
                  {
                    sessions: translate(
                      'components.fork-workstreams.pipelines.changeDialog.runningWarningSessions',
                      '{{count}} running sessions will stop',
                      { count: runningSessions }
                    ),
                    decisions: translate(
                      'components.fork-workstreams.pipelines.changeDialog.runningWarningDecisions',
                      '{{count}} open stage decisions will be withdrawn',
                      { count: openDecisions }
                    )
                  }
                )}
              </span>
            </div>
          ) : null}

          {applyFailed ? (
            <p role="alert" className="text-xs text-destructive">
              {applyFailed}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeModal}>
            {translate('components.fork-workstreams.pipelines.changeDialog.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            disabled={!canApply}
            data-testid="change-pipeline-confirm"
            onClick={() => void apply()}
          >
            {submitting
              ? translate(
                  'components.fork-workstreams.pipelines.changeDialog.applying',
                  'Applying…'
                )
              : translate('components.fork-workstreams.pipelines.changeDialog.apply', 'Apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
