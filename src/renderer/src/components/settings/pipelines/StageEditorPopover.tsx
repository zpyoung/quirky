import React, { useEffect, useMemo } from 'react'
import { ArrowLeft, ArrowRight, Copy, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { StageKind } from '../../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineStage,
  PipelineValidationIssue,
  PipelineValidationTab
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { SettingsSwitchRow } from '../SettingsFormControls'
import { PipelineCastField } from './PipelineCastField'
import { StageEditorGateTab } from './StageEditorGateTab'
import { StageEditorCheckpointsTab } from './StageEditorCheckpointsTab'
import { StageEditorExitTab } from './StageEditorExitTab'
import { StageEditorHandoffTab, StageEditorIoTab } from './StageEditorIoHandoffTabs'
import { StageEditorLensesTab } from './StageEditorLensesTab'
import { StageEditorRoundsTab } from './StageEditorRoundsTab'
import { SkillCombobox } from './StageEditorSkillCombobox'
import { StageEditorTasksTab } from './StageEditorTasksTab'
import { StageEditorLimitsTab, StageEditorSkipTab } from './StageEditorSkipLimitsTabs'

export type StagePopoverTab = Exclude<PipelineValidationTab, 'meta'>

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
    id: 'tasks',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.4a0c9f6cb5', 'Tasks')
  },
  {
    id: 'checkpoints',
    label: translate(
      'auto.components.settings.pipelines.StageEditorPopover.05fdfb1a80',
      'Checkpoints'
    )
  },
  {
    id: 'lenses',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.7d7b84418f', 'Lenses')
  },
  {
    id: 'exit',
    label: translate('auto.components.settings.pipelines.StageEditorPopover.3340f069c3', 'Exit')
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

const TABS_BY_KIND: Record<StageKind, readonly StagePopoverTab[]> = {
  standard: ['instructions', 'gate', 'rounds', 'io', 'handoff', 'skip', 'limits'],
  'task-graph': ['instructions', 'tasks', 'checkpoints', 'handoff', 'skip', 'limits'],
  review: ['instructions', 'lenses', 'exit', 'handoff', 'skip', 'limits']
}

export function popoverTabsForStage(
  stage: PipelineStage
): readonly { id: StagePopoverTab; label: string }[] {
  const visible = TABS_BY_KIND[stage.kind ?? 'standard']
  return POPOVER_TABS.filter((tab) => visible.includes(tab.id))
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
  activeTab: requestedTab,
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
      if (
        document.querySelector(
          '[data-slot="popover-content"][data-state="open"], [data-slot="select-content"][data-state="open"]'
        )
      ) {
        return
      }
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const tabs = popoverTabsForStage(stage)
  const activeTab = tabs.some((tab) => tab.id === requestedTab) ? requestedTab : tabs[0].id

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
  const tasksIssues = issuesByTab.get('tasks') ?? []
  const checkpointsIssues = issuesByTab.get('checkpoints') ?? []
  const lensesIssues = issuesByTab.get('lenses') ?? []
  const exitIssues = issuesByTab.get('exit') ?? []

  return (
    <div
      role="dialog"
      aria-label={translate('settings.pipelines.popover.ariaLabel', 'Stage settings')}
      data-slot="stage-editor-popover"
      className="absolute top-2 right-2 bottom-2 z-20 flex w-[calc(100%-1rem)] max-w-[600px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-floating sm:w-[52%]"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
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
        </div>
        <div className="flex items-center gap-1">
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
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={translate('settings.pipelines.popover.close', 'Close')}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          const matched = tabs.find((t) => t.id === value)
          if (matched) {
            onTabChange(matched.id)
          }
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="border-b border-border px-3">
          <TabsList
            variant="line"
            aria-label={translate('settings.pipelines.popover.tabs', 'Stage settings sections')}
            className="w-full justify-start overflow-x-auto"
          >
            {tabs.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="shrink-0">
                <span className="text-xs">
                  {translate(`settings.pipelines.tabs.${tab.id}`, tab.label)}
                </span>
                {(issuesByTab.get(tab.id)?.length ?? 0) > 0 ? (
                  <span
                    className="size-1.5 rounded-full bg-destructive"
                    aria-label={translate('settings.pipelines.tabHasError', 'has an error')}
                  />
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek p-4">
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

          {activeTab === 'tasks' ? (
            <StageEditorTasksTab stage={stage} issues={tasksIssues} onChange={onChange} />
          ) : null}

          {activeTab === 'checkpoints' ? (
            <StageEditorCheckpointsTab
              stage={stage}
              issues={checkpointsIssues}
              availableSkills={availableSkills}
              onChange={onChange}
            />
          ) : null}

          {activeTab === 'lenses' ? (
            <StageEditorLensesTab
              stage={stage}
              issues={lensesIssues}
              availableSkills={availableSkills}
              onChange={onChange}
            />
          ) : null}

          {activeTab === 'exit' ? (
            <StageEditorExitTab stage={stage} issues={exitIssues} onChange={onChange} />
          ) : null}

          {activeTab === 'io' ? (
            <StageEditorIoTab
              stage={stage}
              earlierStages={earlierStages}
              issues={ioIssues}
              onChange={onChange}
            />
          ) : null}

          {activeTab === 'handoff' ? (
            <StageEditorHandoffTab stage={stage} onChange={onChange} />
          ) : null}

          {activeTab === 'skip' ? <StageEditorSkipTab stage={stage} onChange={onChange} /> : null}

          {activeTab === 'limits' ? (
            <StageEditorLimitsTab stage={stage} issues={limitsIssues} onChange={onChange} />
          ) : null}
        </div>
      </Tabs>
    </div>
  )
}
