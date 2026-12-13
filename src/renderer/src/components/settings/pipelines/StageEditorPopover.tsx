import React, { useMemo } from 'react'
import { ArrowLeft, ArrowRight, Copy, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { FlowInspectorShell } from '../../flow-canvas/FlowInspectorShell'
import { SettingsSwitchRow } from '../SettingsFormControls'
import { PipelineCastField } from './PipelineCastField'
import { StageEditorGateTab } from './StageEditorGateTab'
import { StageEditorHandoffTab, StageEditorIoTab } from './StageEditorIoHandoffTabs'
import { StageEditorRoundsTab } from './StageEditorRoundsTab'
import { SkillCombobox } from './StageEditorSkillCombobox'
import { StageEditorLimitsTab, StageEditorSkipTab } from './StageEditorSkipLimitsTabs'

export type StagePopoverTab =
  | 'instructions'
  | 'gate'
  | 'rounds'
  | 'io'
  | 'handoff'
  | 'skip'
  | 'limits'

const POPOVER_TABS: readonly { id: StagePopoverTab; label: string }[] = [
  {
    id: 'instructions',
    label: translate(
      'auto.components.settings.pipelines.StageEditorPopover.1b818c70d4',
      'Instructions'
    )
  },
  {
    id: 'gate',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.21582f3524', 'Gate')
  },
  {
    id: 'rounds',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.4c88111f0c', 'Rounds')
  },
  {
    id: 'io',
    label: translate(
      'auto.components.settings.pipelines.StageEditorPopover.675c41b0f0',
      'Inputs & outputs'
    )
  },
  {
    id: 'handoff',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.873a814468', 'Handoff')
  },
  {
    id: 'skip',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.97d39eeb3e', 'Skip')
  },
  {
    id: 'limits',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.5ca435f513', 'Limits')
  }
]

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

  const tabs = POPOVER_TABS.map((tab) => ({
    id: tab.id,
    label: translate(`settings.pipelines.tabs.${tab.id}`, tab.label),
    hasError: (issuesByTab.get(tab.id)?.length ?? 0) > 0
  }))

  return (
    <FlowInspectorShell
      ariaLabel={translate('settings.pipelines.popover.ariaLabel', 'Stage settings')}
      slot="stage-editor-popover"
      title={
        <>
          <Input
            aria-label={translate('settings.pipelines.stage.name', 'Stage name')}
            value={stage.name}
            onChange={(event) => onChange({ ...stage, name: event.target.value })}
            className="h-8 min-w-[120px] flex-1"
          />
          <Input
            aria-label={translate('settings.pipelines.stage.id', 'Stage id')}
            value={stage.id}
            onChange={(event) => onChange({ ...stage, id: event.target.value })}
            className="h-8 w-28"
          />
        </>
      }
      actions={
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={stageIndex === 0}
            aria-label={translate('settings.pipelines.stage.moveEarlier', 'Move stage earlier')}
            onClick={() => onMoveStage(-1)}
          >
            <ArrowLeft className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={stageIndex >= totalStages - 1}
            aria-label={translate('settings.pipelines.stage.moveLater', 'Move stage later')}
            onClick={() => onMoveStage(1)}
          >
            <ArrowRight className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={translate('settings.pipelines.stage.duplicate', 'Duplicate stage')}
            onClick={onDuplicateStage}
          >
            <Copy className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={totalStages <= 1}
            aria-label={translate('settings.pipelines.stage.delete', 'Delete stage')}
            onClick={onDeleteStage}
          >
            <span className="inline-flex text-destructive">
              <Trash2 className="size-3.5" />
            </span>
          </Button>
        </>
      }
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={(value) => {
        const matched = POPOVER_TABS.find((t) => t.id === value)
        if (matched) {
          onTabChange(matched.id)
        }
      }}
      tabsLabel={translate('settings.pipelines.popover.tabs', 'Stage settings sections')}
      closeLabel={translate('settings.pipelines.popover.close', 'Close')}
      tabErrorLabel={translate('settings.pipelines.tabHasError', 'has an error')}
      onClose={onClose}
    >
      {activeTab === 'instructions' ? (
        <div className="space-y-4">
          {instructionsIssues.length > 0 ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {instructionsIssues.map((i) => i.message).join(' ')}
            </div>
          ) : null}
          <SkillCombobox
            label={translate('settings.pipelines.instructions.skill', 'Skill')}
            ariaLabel={translate('settings.pipelines.instructions.skill', 'Skill')}
            value={stage.skill}
            availableSkills={availableSkills}
            onChange={(skill) => onChange({ ...stage, skill })}
          />
          <div className="space-y-1.5">
            <Label>{translate('settings.pipelines.instructions.prompt', 'Prompt')}</Label>
            <Textarea
              variant="code"
              aria-label={translate('settings.pipelines.instructions.prompt', 'Prompt')}
              rows={4}
              value={stage.prompt ?? ''}
              placeholder={translate(
                'settings.pipelines.instructions.promptPlaceholder',
                'Instructions appended after the skill, or used alone.'
              )}
              onChange={(event) =>
                onChange({
                  ...stage,
                  prompt: event.target.value.length > 0 ? event.target.value : null
                })
              }
            />
          </div>
          <SettingsSwitchRow
            label={translate('settings.pipelines.instructions.interactive', 'Interactive')}
            description={translate(
              'settings.pipelines.instructions.interactiveDescription',
              'You work directly in the session (such as Brainstorm).'
            )}
            checked={stage.interactive}
            onChange={() => onChange({ ...stage, interactive: !stage.interactive })}
          />
          {stage.rounds === null ? (
            <>
              <PipelineCastField
                label={translate('settings.pipelines.instructions.cast', 'Cast')}
                description={translate(
                  'settings.pipelines.instructions.castDescription',
                  'Agent, model and effort, or a rule with ordered fallbacks.'
                )}
                cast={stage.cast}
                onChange={(cast) => onChange({ ...stage, cast })}
              />
              <SettingsSwitchRow
                label={translate(
                  'settings.pipelines.instructions.continueSession',
                  'Continue previous session'
                )}
                description={translate(
                  'settings.pipelines.instructions.continueSessionDescription',
                  "Reuse the previous stage's session when it uses the same agent."
                )}
                checked={stage.continueSession}
                onChange={() => onChange({ ...stage, continueSession: !stage.continueSession })}
              />
            </>
          ) : (
            <p className="rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              {translate(
                'settings.pipelines.instructions.roundsCastNote',
                'This stage runs in rounds, so cast and session continuation are configured on the Rounds tab.'
              )}
            </p>
          )}
        </div>
      ) : null}

      {activeTab === 'gate' ? (
        <StageEditorGateTab stage={stage} issues={gateIssues} onChange={onChange} />
      ) : null}

      {activeTab === 'rounds' ? (
        <StageEditorRoundsTab
          stage={stage}
          issues={roundsIssues}
          availableSkills={availableSkills}
          onChange={onChange}
        />
      ) : null}

      {activeTab === 'io' ? (
        <StageEditorIoTab
          stage={stage}
          earlierStages={earlierStages}
          issues={ioIssues}
          onChange={onChange}
        />
      ) : null}

      {activeTab === 'handoff' ? <StageEditorHandoffTab stage={stage} onChange={onChange} /> : null}

      {activeTab === 'skip' ? <StageEditorSkipTab stage={stage} onChange={onChange} /> : null}

      {activeTab === 'limits' ? (
        <StageEditorLimitsTab stage={stage} issues={limitsIssues} onChange={onChange} />
      ) : null}
    </FlowInspectorShell>
  )
}
