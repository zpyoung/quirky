import { useMemo, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import {
  inferPipelineIssueKind,
  type PipelineTrackerKindInput
} from '../../../../shared/fork-workstreams/pipeline-tracker-kind'
import type { PipelineLibraryEntry } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { IssueKind } from '../../../../shared/issues/issue-types'
import { selectWorkstreamPipelinesCapable } from '../../fork-workstreams/workstream-selectors'
import {
  PipelinePicker,
  resolvePipelineSelection,
  useHydratedPipelines
} from './ChangePipelineDialog'

export type NewWorkstreamPipelineState = {
  capable: boolean
  pipelines: readonly PipelineLibraryEntry[]
  selectedValue: string
  selectedId: string | null
  inferredKind: IssueKind | null
  setPickedPipelineId: (value: string) => void
}

/** Hydrates available pipelines and resolves the default or picked pipeline for a tracker item. */
export function useNewWorkstreamPipeline(
  kindInput: PipelineTrackerKindInput | null
): NewWorkstreamPipelineState {
  const capable = useAppStore((s) => selectWorkstreamPipelinesCapable(s, LOCAL_EXECUTION_HOST_ID))
  const pipelines = useHydratedPipelines(capable)
  const [pickedPipelineId, setPickedPipelineId] = useState<string | undefined>(undefined)
  const inferredKind = useMemo(() => inferPipelineIssueKind(kindInput), [kindInput])
  const { value: selectedValue, entry } = useMemo(
    () => resolvePipelineSelection(pipelines, pickedPipelineId, inferredKind),
    [pipelines, pickedPipelineId, inferredKind]
  )
  return {
    capable,
    pipelines,
    selectedValue,
    selectedId: entry?.id ?? null,
    inferredKind,
    setPickedPipelineId
  }
}

/** Pipeline selector field and stage preview for the New Workstream dialog. */
export function NewWorkstreamPipelineField({
  pipeline
}: {
  pipeline: NewWorkstreamPipelineState
}): React.JSX.Element | null {
  if (!pipeline.capable) {
    return null
  }
  return (
    <PipelinePicker
      id="new-workstream-pipeline-select"
      triggerTestId="pipeline-select"
      label={translate('components.fork-workstreams.pipelines.newWorkstream.label', 'Pipeline')}
      placeholder={translate(
        'components.fork-workstreams.pipelines.newWorkstream.placeholder',
        'Select a pipeline'
      )}
      pipelines={pipeline.pipelines}
      value={pipeline.selectedValue}
      onValueChange={pipeline.setPickedPipelineId}
      inferredKind={pipeline.inferredKind}
      allowNone
      showStagePreview
    />
  )
}
