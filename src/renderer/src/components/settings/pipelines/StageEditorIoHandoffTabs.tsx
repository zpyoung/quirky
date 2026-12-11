import React, { useMemo } from 'react'
import { Plus, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { SettingsSwitchRow } from '../SettingsFormControls'
import { getStableRowKey, replaceWithStableRowKey } from './stage-editor-row-keys'

export function StageEditorIoTab({
  stage,
  earlierStages,
  issues,
  onChange
}: {
  stage: PipelineStage
  earlierStages: readonly PipelineStage[]
  issues: readonly PipelineValidationIssue[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element {
  const availableInputs = useMemo(() => {
    const result: { stageId: string; stageName: string; output: string }[] = []
    for (const earlier of earlierStages) {
      for (const out of earlier.outputs) {
        if (out.key.trim()) {
          result.push({ stageId: earlier.id, stageName: earlier.name, output: out.key })
        }
      }
    }
    return result
  }, [earlierStages])

  const toggleInput = (stageId: string, output: string): void => {
    const exists = stage.inputs.some(
      (entry) => entry.stageId === stageId && entry.output === output
    )
    onChange({
      ...stage,
      inputs: exists
        ? stage.inputs.filter((entry) => !(entry.stageId === stageId && entry.output === output))
        : [...stage.inputs, { stageId, output }]
    })
  }

  return (
    <div className="space-y-5">
      {issues.length > 0 ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {issues.map((i) => i.message).join(' ')}
        </div>
      ) : null}
      <div className="space-y-2">
        <Label>{translate('settings.pipelines.io.inputs', 'Inputs from earlier stages')}</Label>
        {availableInputs.length === 0 && stage.inputs.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {translate(
              'settings.pipelines.io.noEarlierOutputs',
              'No earlier stages declare named outputs yet.'
            )}
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {availableInputs.map((item) => {
              const selected = stage.inputs.some(
                (entry) => entry.stageId === item.stageId && entry.output === item.output
              )
              return (
                <Button
                  key={`${item.stageId}.${item.output}`}
                  type="button"
                  size="xs"
                  variant={selected ? 'default' : 'outline'}
                  aria-pressed={selected}
                  onClick={() => toggleInput(item.stageId, item.output)}
                >
                  <span className="font-mono">
                    {item.stageId}.{item.output}
                  </span>
                </Button>
              )
            })}
            {stage.inputs
              .filter(
                (entry) =>
                  !availableInputs.some(
                    (a) => a.stageId === entry.stageId && a.output === entry.output
                  )
              )
              .map((stale) => (
                <Badge key={`stale-${stale.stageId}.${stale.output}`} variant="destructive">
                  <span className="font-mono">
                    {stale.stageId}.{stale.output}
                  </span>
                  <button
                    type="button"
                    aria-label={translate(
                      'auto.components.settings.pipelines.StageEditorIoHandoffTabs.e5ef96d2dc',
                      'Remove {{value0}}.{{value1}}',
                      { value0: stale.stageId, value1: stale.output }
                    )}
                    onClick={() => toggleInput(stale.stageId, stale.output)}
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              ))}
          </div>
        )}
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{translate('settings.pipelines.io.outputs', 'Declared outputs')}</Label>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() =>
              onChange({ ...stage, outputs: [...stage.outputs, { key: '', path: '' }] })
            }
          >
            <Plus className="size-3" />
            {translate('settings.pipelines.io.addOutput', 'Add output')}
          </Button>
        </div>
        {stage.outputs.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {translate(
              'settings.pipelines.io.noOutputs',
              'No required files besides the handoff note.'
            )}
          </p>
        ) : (
          <div className="space-y-2">
            {stage.outputs.map((output, idx) => (
              <div key={getStableRowKey(output)} className="flex items-center gap-2">
                <Input
                  aria-label={translate('settings.pipelines.io.outputKey', 'Output {{index}} key', {
                    index: idx + 1
                  })}
                  className="h-8 w-32"
                  placeholder={translate(
                    'auto.components.settings.pipelines.StageEditorIoHandoffTabs.aa811ee751',
                    'key'
                  )}
                  value={output.key}
                  onChange={(event) => {
                    const updated = [...stage.outputs]
                    updated[idx] = replaceWithStableRowKey(output, {
                      ...output,
                      key: event.target.value
                    })
                    onChange({ ...stage, outputs: updated })
                  }}
                />
                <Input
                  aria-label={translate(
                    'settings.pipelines.io.outputPath',
                    'Output {{index}} path',
                    { index: idx + 1 }
                  )}
                  className="h-8 flex-1"
                  placeholder={translate(
                    'auto.components.settings.pipelines.StageEditorIoHandoffTabs.56698f0779',
                    'logic.md'
                  )}
                  value={output.path}
                  onChange={(event) => {
                    const updated = [...stage.outputs]
                    updated[idx] = replaceWithStableRowKey(output, {
                      ...output,
                      path: event.target.value
                    })
                    onChange({ ...stage, outputs: updated })
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={translate(
                    'settings.pipelines.io.removeOutput',
                    'Remove output {{index}}',
                    { index: idx + 1 }
                  )}
                  onClick={() =>
                    onChange({
                      ...stage,
                      outputs: stage.outputs.filter((_, i) => i !== idx)
                    })
                  }
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function StageEditorHandoffTab({
  stage,
  onChange
}: {
  stage: PipelineStage
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label>{translate('settings.pipelines.handoff.template', 'Handoff template')}</Label>
        <Textarea
          variant="code"
          aria-label={translate('settings.pipelines.handoff.template', 'Handoff template')}
          rows={5}
          value={stage.handoffTemplate ?? ''}
          placeholder={translate(
            'settings.pipelines.handoff.templatePlaceholder',
            'e.g. Summary of changes, open questions, what to watch.'
          )}
          onChange={(event) =>
            onChange({
              ...stage,
              handoffTemplate: event.target.value.length > 0 ? event.target.value : null
            })
          }
        />
      </div>
      <SettingsSwitchRow
        label={translate('settings.pipelines.handoff.approval', 'Require handoff approval')}
        description={translate(
          'settings.pipelines.handoff.approvalDescription',
          'Ask for your approval of the handoff note before the next stage opens.'
        )}
        checked={stage.handoffApproval}
        onChange={() => onChange({ ...stage, handoffApproval: !stage.handoffApproval })}
      />
    </div>
  )
}
