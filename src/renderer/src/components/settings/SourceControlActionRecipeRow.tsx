import { useId } from 'react'
import type { AgentLaunchOptionSelection } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { SourceControlRecipeAgentPicker } from '../source-control/SourceControlRecipeAgentPicker'
import { SourceControlRecipeArguments } from '../source-control/SourceControlRecipeArguments'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { CustomAgentId } from '../../../../shared/commit-message-agent-spec'
import { isCustomAgentId } from '../../../../shared/commit-message-agent-spec'
import {
  SOURCE_CONTROL_ACTION_LABELS,
  type AiActionId
} from '../../../../shared/source-control-ai-actions'
import { SourceControlActionVariableChips } from '../source-control/SourceControlActionVariableChips'
import { Button } from '../ui/button'
import { Label } from '../ui/label'
import type { ActionRecipeDraftValue } from './source-control-ai-action-recipe-draft'
import {
  getActionDescriptions,
  getSourceControlActionAgentSupportText,
  getSourceControlActionAgentWarningText,
  getSourceControlAgentArgsPlaceholder
} from './source-control-action-recipe-options'
import { translate } from '@/i18n/i18n'

type SourceControlActionRecipeRowProps<ActionId extends AiActionId> = {
  actionId: ActionId
  selectedAgent: TuiAgent | CustomAgentId | null
  draftValue: ActionRecipeDraftValue
  baseValue: ActionRecipeDraftValue
  defaultTuiAgent: GlobalSettings['defaultTuiAgent']
  target?: AgentDetectionTarget | null
  isSavingTemplate: boolean
  hasUnsavedChanges?: boolean
  repoOverrideNote?: React.ReactNode
  onAgentChange: (
    actionId: ActionId,
    agent: TuiAgent | CustomAgentId | null,
    options?: AgentLaunchOptionSelection
  ) => void
  onTemplateChange: (actionId: ActionId, value: string) => void
  onAgentArgsChange: (actionId: ActionId, value: string) => void
  onLaunchOptionsChange: (actionId: ActionId, value: AgentLaunchOptionSelection) => void
  onAppendVariable: (actionId: ActionId, variable: string) => void
  onDiscard: (actionId: ActionId) => void
  onSave: (actionId: ActionId) => void
}

function resolveAgentArgsPlaceholderAgent(
  selectedAgent: TuiAgent | CustomAgentId | null | undefined,
  defaultTuiAgent: GlobalSettings['defaultTuiAgent']
): TuiAgent | null {
  if (selectedAgent && !isCustomAgentId(selectedAgent)) {
    return selectedAgent
  }
  return defaultTuiAgent && defaultTuiAgent !== 'blank' ? defaultTuiAgent : null
}

function getActionLabel(actionId: AiActionId): string {
  if (actionId === 'conversationName') {
    return translate('settings.chat.names.recipe', 'Chat name')
  }
  if (actionId === 'dictationCleanup') {
    return translate('components.settings.voice.cleanup.label', 'AI cleanup')
  }
  return SOURCE_CONTROL_ACTION_LABELS[actionId]
}

export function SourceControlActionRecipeRow<ActionId extends AiActionId>({
  actionId,
  selectedAgent,
  draftValue,
  baseValue,
  defaultTuiAgent,
  target,
  isSavingTemplate,
  hasUnsavedChanges,
  repoOverrideNote,
  onAgentChange,
  onTemplateChange,
  onAgentArgsChange,
  onLaunchOptionsChange,
  onAppendVariable,
  onDiscard,
  onSave
}: SourceControlActionRecipeRowProps<ActionId>): React.JSX.Element {
  const fieldId = useId()
  const templateDirty =
    hasUnsavedChanges ?? JSON.stringify(draftValue) !== JSON.stringify(baseValue)
  const launchAgent = resolveAgentArgsPlaceholderAgent(selectedAgent, defaultTuiAgent)
  const agentArgsPlaceholder = getSourceControlAgentArgsPlaceholder(launchAgent)
  const agentWarningText = getSourceControlActionAgentWarningText(actionId, selectedAgent)
  const agentSupportText = getSourceControlActionAgentSupportText(actionId)

  return (
    <div className="rounded-md border border-border px-3 py-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-medium text-foreground">{getActionLabel(actionId)}</p>
          <p className="text-[11px] text-muted-foreground">{getActionDescriptions()[actionId]}</p>
        </div>
        <div className="w-full shrink-0 space-y-1 sm:w-[220px]">
          <SourceControlRecipeAgentPicker
            actionId={actionId}
            selectedAgent={selectedAgent}
            launchOptions={draftValue.launchOptions}
            defaultAgent={defaultTuiAgent}
            target={target}
            disabled={isSavingTemplate}
            onAgentChange={(agent, options) => onAgentChange(actionId, agent, options)}
            onLaunchOptionsChange={(options) => onLaunchOptionsChange(actionId, options)}
          />
          {agentWarningText ? (
            <p className="text-[11px] text-destructive">{agentWarningText}</p>
          ) : agentSupportText ? (
            <p className="text-[11px] text-muted-foreground">{agentSupportText}</p>
          ) : null}
        </div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-[220px_1fr]">
        <SourceControlRecipeArguments
          id={`${fieldId}-args`}
          agent={launchAgent}
          value={draftValue.agentArgs ?? ''}
          launchOptions={draftValue.launchOptions}
          placeholder={agentArgsPlaceholder}
          onChange={(value) => onAgentArgsChange(actionId, value)}
        />
        <div className="space-y-2">
          <Label className="text-xs" htmlFor={`${fieldId}-template`}>
            {translate(
              'auto.components.settings.SourceControlAiActionRecipeDefaults.fb09da4345',
              'Command template'
            )}
          </Label>
          <textarea
            id={`${fieldId}-template`}
            value={draftValue.commandInputTemplate}
            rows={3}
            spellCheck={false}
            onChange={(event) => onTemplateChange(actionId, event.target.value)}
            className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring"
          />
          <SourceControlActionVariableChips
            actionId={actionId}
            onInsert={(variable) => onAppendVariable(actionId, variable)}
          />
        </div>
      </div>
      <div className="mt-3 space-y-2">
        {repoOverrideNote}
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-muted-foreground">
            {templateDirty
              ? translate(
                  'auto.components.settings.SourceControlAiActionRecipeDefaults.817128d94e',
                  'Unsaved changes'
                )
              : translate(
                  'auto.components.settings.SourceControlAiActionRecipeDefaults.9d3cc627f8',
                  'Saved'
                )}
          </p>
          <div className="flex items-center gap-2">
            {templateDirty ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => onDiscard(actionId)}
                disabled={isSavingTemplate}
              >
                {translate(
                  'auto.components.settings.SourceControlAiActionRecipeDefaults.b3914ecbbc',
                  'Discard'
                )}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => onSave(actionId)}
              disabled={!templateDirty || isSavingTemplate}
            >
              {isSavingTemplate
                ? translate(
                    'auto.components.settings.SourceControlAiActionRecipeDefaults.4f549a5fa8',
                    'Saving...'
                  )
                : translate(
                    'auto.components.settings.SourceControlAiActionRecipeDefaults.d18d665e12',
                    'Save'
                  )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
