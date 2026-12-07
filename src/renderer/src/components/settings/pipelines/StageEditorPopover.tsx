import React, { useEffect, useMemo } from 'react'
import { ArrowLeft, ArrowRight, Copy, Plus, Trash2, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { DEFAULT_STAGE_LIMITS } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineStage,
  PipelineValidationIssue,
  StageLimits,
  StageSkipCondition
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NumberField, SettingsSwitchRow } from '../SettingsFormControls'
import { PipelineCastField } from './PipelineCastField'
import { StageEditorGateTab } from './StageEditorGateTab'
import { StageEditorRoundsTab } from './StageEditorRoundsTab'
import { SkillCombobox } from './StageEditorSkillCombobox'
export type StagePopoverTab = 'instructions' | 'gate' | 'rounds' | 'io' | 'handoff' | 'skip' | 'limits'

const POPOVER_TABS: readonly { id: StagePopoverTab; label: string }[] = [
  { id: 'instructions', label: 'Instructions' },
  { id: 'gate', label: 'Gate' },
  { id: 'rounds', label: 'Rounds' },
  { id: 'io', label: 'Inputs & outputs' },
  { id: 'handoff', label: 'Handoff' },
  { id: 'skip', label: 'Skip' },
  { id: 'limits', label: 'Limits' }
]


const SKIP_CONDITION_KINDS: readonly { value: StageSkipCondition['kind']; label: string }[] = [
  { value: 'diff-lines-lt', label: 'Diff lines under' },
  { value: 'changed-files-match', label: 'Changed files match glob' },
  { value: 'workspace-kind', label: 'Workspace kind is folder' },
  { value: 'shell', label: 'Shell command exits 0' }
]


const LIMIT_FIELD_SPECS: readonly { key: keyof StageLimits; label: string; description: string; defaultValue: number; max?: number; suffix?: string }[] = [
  { key: 'softMinutes', label: 'Soft limit (minutes)', description: 'When Quirky tells the orchestrator a session is running long.', defaultValue: DEFAULT_STAGE_LIMITS.softMinutes, suffix: 'min' },
  { key: 'hardMinutes', label: 'Hard limit (minutes)', description: 'When Quirky interrupts the turn and asks you (must exceed soft limit).', defaultValue: DEFAULT_STAGE_LIMITS.hardMinutes, suffix: 'min' },
  { key: 'idleMinutes', label: 'Idle limit (minutes)', description: 'Minutes of inactivity while working before notifying the orchestrator.', defaultValue: DEFAULT_STAGE_LIMITS.idleMinutes, suffix: 'min' },
  { key: 'noProgressMinutes', label: 'No-progress window (minutes)', description: 'Minutes without a file change on editing roles.', defaultValue: DEFAULT_STAGE_LIMITS.noProgressMinutes, suffix: 'min' },
  { key: 'relaunches', label: 'Relaunches', description: 'Automatic session relaunches after crash or stall (0–10).', defaultValue: DEFAULT_STAGE_LIMITS.relaunches, max: 99 }
]


let nextRowKeyCounter = 0
const stableRowKeys = new WeakMap<object, string>()

function getStableRowKey(item: object): string {
  const existing = stableRowKeys.get(item)
  if (existing) {
    return existing
  }
  nextRowKeyCounter += 1
  const created = `row_${nextRowKeyCounter}`
  stableRowKeys.set(item, created)
  return created
}

function replaceWithStableRowKey<T extends object>(prevItem: T, nextItem: T): T {
  const existing = stableRowKeys.get(prevItem)
  if (existing) {
    stableRowKeys.set(nextItem, existing)
  }
  return nextItem
}


type StageEditorPopoverProps = {
  stage: PipelineStage
  stageIndex: number
  totalStages: number
  earlierStages: readonly PipelineStage[]
  issues: readonly PipelineValidationIssue[]
  activeTab: StagePopoverTab
  availableSkills: readonly string[]
  onTabChange: (tab: StagePopoverTab) => void
  onChange: (nextStage: PipelineStage) => void
  onMoveStage: (direction: -1 | 1) => void
  onDuplicateStage: () => void
  onDeleteStage: () => void
  onClose: () => void
}

export function StageEditorPopover({
  stage,
  stageIndex,
  totalStages,
  earlierStages,
  issues,
  activeTab,
  availableSkills,
  onTabChange,
  onChange,
  onMoveStage,
  onDuplicateStage,
  onDeleteStage,
  onClose
}: StageEditorPopoverProps): React.JSX.Element {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      // Why: let inner Radix Select or Skill Combobox popovers close on Escape first.
      if (document.querySelector('[data-slot="popover-content"][data-state="open"], [data-slot="select-content"][data-state="open"]')) {
        return
      }
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const issuesByTab = useMemo(() => {
    const map = new Map<StagePopoverTab, PipelineValidationIssue[]>()
    for (const issue of issues) {
      if (!issue.tab || issue.tab === 'meta') {
        continue
      }
      const existing = map.get(issue.tab) ?? []
      existing.push(issue)
      map.set(issue.tab, existing)
    }
    return map
  }, [issues])

  const gateIssues = issuesByTab.get('gate') ?? []
  const roundsIssues = issuesByTab.get('rounds') ?? []
  const instructionsIssues = issuesByTab.get('instructions') ?? []
  const ioIssues = issuesByTab.get('io') ?? []
  const limitsIssues = issuesByTab.get('limits') ?? []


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
    const exists = stage.inputs.some((entry) => entry.stageId === stageId && entry.output === output)
    onChange({
      ...stage,
      inputs: exists ? stage.inputs.filter((entry) => !(entry.stageId === stageId && entry.output === output)) : [...stage.inputs, { stageId, output }]
    })
  }


  return (
    <div
      role="dialog"
      aria-label={translate('settings.pipelines.popover.ariaLabel', 'Stage settings')}
      data-slot="stage-editor-popover"
      className="absolute top-2 right-2 bottom-2 z-20 flex w-[calc(100%-1rem)] max-w-[600px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-floating sm:w-[52%]"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Input aria-label={translate('settings.pipelines.stage.name', 'Stage name')} value={stage.name} onChange={(event) => onChange({ ...stage, name: event.target.value })} className="h-8 min-w-[120px] flex-1" />
          <Input aria-label={translate('settings.pipelines.stage.id', 'Stage id')} value={stage.id} onChange={(event) => onChange({ ...stage, id: event.target.value })} className="h-8 w-28" />
        </div>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon-xs" disabled={stageIndex === 0} aria-label={translate('settings.pipelines.stage.moveEarlier', 'Move stage earlier')} onClick={() => onMoveStage(-1)}><ArrowLeft className="size-3.5" /></Button>
          <Button type="button" variant="ghost" size="icon-xs" disabled={stageIndex >= totalStages - 1} aria-label={translate('settings.pipelines.stage.moveLater', 'Move stage later')} onClick={() => onMoveStage(1)}><ArrowRight className="size-3.5" /></Button>
          <Button type="button" variant="ghost" size="icon-xs" aria-label={translate('settings.pipelines.stage.duplicate', 'Duplicate stage')} onClick={onDuplicateStage}><Copy className="size-3.5" /></Button>
          <Button type="button" variant="ghost" size="icon-xs" disabled={totalStages <= 1} aria-label={translate('settings.pipelines.stage.delete', 'Delete stage')} onClick={onDeleteStage}><span className="inline-flex text-destructive"><Trash2 className="size-3.5" /></span></Button>
          <Button type="button" variant="ghost" size="icon-xs" aria-label={translate('settings.pipelines.popover.close', 'Close')} onClick={onClose}><X className="size-4" /></Button>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(value) => { const matched = POPOVER_TABS.find((t) => t.id === value); if (matched) { onTabChange(matched.id) } }} className="flex min-h-0 flex-1 flex-col">
        <div className="border-b border-border px-3">
          <TabsList variant="line" aria-label={translate('settings.pipelines.popover.tabs', 'Stage settings sections')} className="w-full justify-start overflow-x-auto">
            {POPOVER_TABS.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="shrink-0">
                <span className="text-xs">{translate(`settings.pipelines.tabs.${tab.id}`, tab.label)}</span>
                {(issuesByTab.get(tab.id)?.length ?? 0) > 0 ? <span className="size-1.5 rounded-full bg-destructive" aria-label={translate('settings.pipelines.tabHasError', 'has an error')} /> : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek p-4">
          {activeTab === 'instructions' ? (
            <div className="space-y-4">
              {instructionsIssues.length > 0 ? <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{instructionsIssues.map((i) => i.message).join(' ')}</div> : null}
              <SkillCombobox label={translate('settings.pipelines.instructions.skill', 'Skill')} ariaLabel={translate('settings.pipelines.instructions.skill', 'Skill')} value={stage.skill} availableSkills={availableSkills} onChange={(skill) => onChange({ ...stage, skill })} />
              <div className="space-y-1.5">
                <Label>{translate('settings.pipelines.instructions.prompt', 'Prompt')}</Label>
                <Textarea variant="code" aria-label={translate('settings.pipelines.instructions.prompt', 'Prompt')} rows={4} value={stage.prompt ?? ''} placeholder={translate('settings.pipelines.instructions.promptPlaceholder', 'Instructions appended after the skill, or used alone.')} onChange={(event) => onChange({ ...stage, prompt: event.target.value.length > 0 ? event.target.value : null })} />
              </div>
              <SettingsSwitchRow label={translate('settings.pipelines.instructions.interactive', 'Interactive')} description={translate('settings.pipelines.instructions.interactiveDescription', 'You work directly in the session (such as Brainstorm).')} checked={stage.interactive} onChange={() => onChange({ ...stage, interactive: !stage.interactive })} />
              {stage.rounds === null ? (
                <>
                  <PipelineCastField label={translate('settings.pipelines.instructions.cast', 'Cast')} description={translate('settings.pipelines.instructions.castDescription', 'Agent, model and effort, or a rule with ordered fallbacks.')} cast={stage.cast} onChange={(cast) => onChange({ ...stage, cast })} />
                  <SettingsSwitchRow label={translate('settings.pipelines.instructions.continueSession', 'Continue previous session')} description={translate('settings.pipelines.instructions.continueSessionDescription', "Reuse the previous stage's session when it uses the same agent.")} checked={stage.continueSession} onChange={() => onChange({ ...stage, continueSession: !stage.continueSession })} />
                </>
              ) : (
                <p className="rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                  {translate('settings.pipelines.instructions.roundsCastNote', 'This stage runs in rounds, so cast and session continuation are configured on the Rounds tab.')}
                </p>
              )}
            </div>
          ) : null}

          {activeTab === 'gate' ? (
            <StageEditorGateTab stage={stage} issues={gateIssues} onChange={onChange} />
          ) : null}

          {activeTab === 'rounds' ? (
            <StageEditorRoundsTab stage={stage} issues={roundsIssues} availableSkills={availableSkills} onChange={onChange} />
          ) : null}

          {activeTab === 'io' ? (
            <div className="space-y-5">
              {ioIssues.length > 0 ? <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{ioIssues.map((i) => i.message).join(' ')}</div> : null}
              <div className="space-y-2">
                <Label>{translate('settings.pipelines.io.inputs', 'Inputs from earlier stages')}</Label>
                {availableInputs.length === 0 && stage.inputs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{translate('settings.pipelines.io.noEarlierOutputs', 'No earlier stages declare named outputs yet.')}</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {availableInputs.map((item) => {
                      const selected = stage.inputs.some((entry) => entry.stageId === item.stageId && entry.output === item.output)
                      return (
                        <Button key={`${item.stageId}.${item.output}`} type="button" size="xs" variant={selected ? 'default' : 'outline'} aria-pressed={selected} onClick={() => toggleInput(item.stageId, item.output)}>
                          <span className="font-mono">{item.stageId}.{item.output}</span>
                        </Button>
                      )
                    })}
                    {stage.inputs.filter((entry) => !availableInputs.some((a) => a.stageId === entry.stageId && a.output === entry.output)).map((stale) => (
                      <Badge key={`stale-${stale.stageId}.${stale.output}`} variant="destructive">
                        <span className="font-mono">{stale.stageId}.{stale.output}</span>
                        <button type="button" aria-label={`Remove ${stale.stageId}.${stale.output}`} onClick={() => toggleInput(stale.stageId, stale.output)}><X className="size-3" /></button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>{translate('settings.pipelines.io.outputs', 'Declared outputs')}</Label>
                  <Button type="button" variant="ghost" size="xs" onClick={() => onChange({ ...stage, outputs: [...stage.outputs, { key: '', path: '' }] })}><Plus className="size-3" />{translate('settings.pipelines.io.addOutput', 'Add output')}</Button>
                </div>
                {stage.outputs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{translate('settings.pipelines.io.noOutputs', 'No required files besides the handoff note.')}</p>
                ) : (
                  <div className="space-y-2">
                    {stage.outputs.map((output, idx) => (
                      <div key={getStableRowKey(output)} className="flex items-center gap-2">
                        <Input aria-label={translate('settings.pipelines.io.outputKey', `Output ${idx + 1} key`)} className="h-8 w-32" placeholder="key" value={output.key} onChange={(event) => { const updated = [...stage.outputs]; updated[idx] = replaceWithStableRowKey(output, { ...output, key: event.target.value }); onChange({ ...stage, outputs: updated }) }} />
                        <Input aria-label={translate('settings.pipelines.io.outputPath', `Output ${idx + 1} path`)} className="h-8 flex-1" placeholder="logic.md" value={output.path} onChange={(event) => { const updated = [...stage.outputs]; updated[idx] = replaceWithStableRowKey(output, { ...output, path: event.target.value }); onChange({ ...stage, outputs: updated }) }} />
                        <Button type="button" variant="ghost" size="icon-xs" aria-label={translate('settings.pipelines.io.removeOutput', `Remove output ${idx + 1}`)} onClick={() => onChange({ ...stage, outputs: stage.outputs.filter((_, i) => i !== idx) })}><X className="size-3.5" /></Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {activeTab === 'handoff' ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label>{translate('settings.pipelines.handoff.template', 'Handoff template')}</Label>
                <Textarea variant="code" aria-label={translate('settings.pipelines.handoff.template', 'Handoff template')} rows={5} value={stage.handoffTemplate ?? ''} placeholder={translate('settings.pipelines.handoff.templatePlaceholder', 'e.g. Summary of changes, open questions, what to watch.')} onChange={(event) => onChange({ ...stage, handoffTemplate: event.target.value.length > 0 ? event.target.value : null })} />
              </div>
              <SettingsSwitchRow label={translate('settings.pipelines.handoff.approval', 'Require handoff approval')} description={translate('settings.pipelines.handoff.approvalDescription', 'Ask for your approval of the handoff note before the next stage opens.')} checked={stage.handoffApproval} onChange={() => onChange({ ...stage, handoffApproval: !stage.handoffApproval })} />
            </div>
          ) : null}

          {activeTab === 'skip' ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>{translate('settings.pipelines.skip.conditions', 'Skip conditions')}</Label>
                  <Button type="button" variant="ghost" size="xs" onClick={() => onChange({ ...stage, skipConditions: [...stage.skipConditions, { kind: 'diff-lines-lt', lines: 20 }] })}><Plus className="size-3" />{translate('settings.pipelines.skip.addCondition', 'Add condition')}</Button>
                </div>
                {stage.skipConditions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{translate('settings.pipelines.skip.noConditions', 'No automatic skip conditions. The orchestrator can still request a skip as a decision.')}</p>
                ) : (
                  <div className="space-y-2">
                    {stage.skipConditions.map((condition, idx) => (
                      <div key={getStableRowKey(condition)} className="flex items-center gap-2">
                        <Select value={condition.kind} onValueChange={(value) => {
                          const updated = [...stage.skipConditions]
                          if (value === 'diff-lines-lt') { updated[idx] = replaceWithStableRowKey(condition, { kind: 'diff-lines-lt', lines: 20 }) }
                          else if (value === 'changed-files-match') { updated[idx] = replaceWithStableRowKey(condition, { kind: 'changed-files-match', glob: '**/*.md' }) }
                          else if (value === 'workspace-kind') { updated[idx] = replaceWithStableRowKey(condition, { kind: 'workspace-kind', value: 'folder' }) }
                          else if (value === 'shell') { updated[idx] = replaceWithStableRowKey(condition, { kind: 'shell', command: '' }) }
                          onChange({ ...stage, skipConditions: updated })
                        }}>
                          <SelectTrigger size="sm" aria-label={translate('settings.pipelines.skip.conditionKind', `Skip condition ${idx + 1} kind`)} className="h-8 w-[190px]"><SelectValue /></SelectTrigger>
                          <SelectContent>{SKIP_CONDITION_KINDS.map((o) => <SelectItem key={o.value} value={o.value}>{translate(`settings.pipelines.skip.kind.${o.value}`, o.label)}</SelectItem>)}</SelectContent>
                        </Select>
                        {condition.kind === 'diff-lines-lt' ? (
                          <Input type="number" min={1} aria-label={translate('settings.pipelines.skip.lines', `Skip condition ${idx + 1} lines`)} className="h-8 w-24" value={condition.lines} onChange={(event) => { const lines = Number.parseInt(event.target.value, 10); const updated = [...stage.skipConditions]; updated[idx] = replaceWithStableRowKey(condition, { kind: 'diff-lines-lt', lines: Number.isFinite(lines) ? lines : 0 }); onChange({ ...stage, skipConditions: updated }) }} />
                        ) : condition.kind === 'changed-files-match' ? (
                          <Input aria-label={translate('settings.pipelines.skip.glob', `Skip condition ${idx + 1} glob`)} className="h-8 flex-1" value={condition.glob} placeholder="**/*.md" onChange={(event) => { const updated = [...stage.skipConditions]; updated[idx] = replaceWithStableRowKey(condition, { kind: 'changed-files-match', glob: event.target.value }); onChange({ ...stage, skipConditions: updated }) }} />
                        ) : condition.kind === 'workspace-kind' ? (
                          <span className="flex-1 font-mono text-xs text-muted-foreground">folder</span>
                        ) : (
                          <Input aria-label={translate('settings.pipelines.skip.command', `Skip condition ${idx + 1} command`)} className="h-8 flex-1" value={condition.command} placeholder="git diff --quiet" onChange={(event) => { const updated = [...stage.skipConditions]; updated[idx] = replaceWithStableRowKey(condition, { kind: 'shell', command: event.target.value }); onChange({ ...stage, skipConditions: updated }) }} />
                        )}
                        <Button type="button" variant="ghost" size="icon-xs" aria-label={translate('settings.pipelines.skip.remove', `Remove skip condition ${idx + 1}`)} onClick={() => onChange({ ...stage, skipConditions: stage.skipConditions.filter((_, i) => i !== idx) })}><X className="size-3.5" /></Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <SettingsSwitchRow label={translate('settings.pipelines.skip.required', 'Required stage')} description={translate('settings.pipelines.skip.requiredDescription', 'Only you can skip this stage or pass it without its gate.')} checked={stage.required} onChange={() => onChange({ ...stage, required: !stage.required })} />
            </div>
          ) : null}

          {activeTab === 'limits' ? (
            <div className="space-y-3">
              {limitsIssues.length > 0 ? <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{limitsIssues.map((i) => i.message).join(' ')}</div> : null}
              {LIMIT_FIELD_SPECS.map((spec) => (
                <NumberField
                  key={spec.key}
                  label={translate(`settings.pipelines.limits.${spec.key}`, spec.label)}
                  description={translate(`settings.pipelines.limits.${spec.key}Description`, spec.description)}
                  value={stage.limits[spec.key]}
                  defaultValue={spec.defaultValue}
                  min={0}
                  max={spec.max}
                  integer
                  suffix={spec.suffix}
                  onChange={(value) => onChange({ ...stage, limits: { ...stage.limits, [spec.key]: value } })}
                />
              ))}
            </div>
          ) : null}
        </div>
      </Tabs>
    </div>
  )
}
