import AgentLaunchPicker, { type AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { Button } from '@/components/ui/button'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import { CUSTOM_AGENT_ID, type CustomAgentId } from '../../../../shared/commit-message-agent-spec'
import type { AgentLaunchOptionSelection } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { AiActionId } from '../../../../shared/source-control-ai-actions'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import {
  AI_TEXT_ACTION_ID_SET,
  getAgentCatalogForAction
} from '../settings/source-control-action-recipe-options'
import { openSourceControlPickerAgentSettings } from './source-control-picker-target'

export function recipeAgentFromPick(pick: AgentLaunchPick): TuiAgent | CustomAgentId | null {
  return pick.agent === CUSTOM_AGENT_ID || isTuiAgent(pick.agent) ? pick.agent : null
}

export function SourceControlRecipeAgentPicker({
  actionId,
  selectedAgent,
  launchOptions,
  defaultAgent,
  target,
  disabled,
  onAgentChange,
  onLaunchOptionsChange
}: {
  actionId: AiActionId
  selectedAgent: TuiAgent | CustomAgentId | null | undefined
  launchOptions?: AgentLaunchOptionSelection
  defaultAgent?: TuiAgent | 'blank' | null
  target?: AgentDetectionTarget | null
  disabled?: boolean
  onAgentChange: (
    agent: TuiAgent | CustomAgentId | null,
    options?: AgentLaunchOptionSelection
  ) => void
  onLaunchOptionsChange: (options: AgentLaunchOptionSelection) => void
}): React.JSX.Element {
  return (
    <div className="min-w-0 space-y-1">
      <AgentLaunchPicker
        value={{ agent: selectedAgent ?? null, overrides: launchOptions }}
        agents={getAgentCatalogForAction(actionId, selectedAgent)}
        defaultAgent={defaultAgent}
        target={target ?? null}
        textTask={AI_TEXT_ACTION_ID_SET.has(actionId)}
        allowChat={false}
        allowBlankTerminal={false}
        onOpenManageAgents={openSourceControlPickerAgentSettings}
        triggerClassName="w-full"
        disabled={disabled}
        ariaLabel={translate(
          'auto.components.settings.RepositorySourceControlAiActionRows.f4310cf63f',
          'Agent'
        )}
        onValueChange={(pick) => {
          if (pick.agent === 'chat') {
            return
          }
          const agent = recipeAgentFromPick(pick)
          const options = pick.overrides
            ? { model: pick.overrides.model, optionValues: pick.overrides.optionValues }
            : undefined
          if (agent !== (selectedAgent ?? null)) {
            onAgentChange(agent, options)
          } else {
            onLaunchOptionsChange(options ?? {})
          }
        }}
      />
      {selectedAgent && !disabled ? (
        <Button type="button" variant="link" size="xs" onClick={() => onAgentChange(null)}>
          {translate(
            'auto.components.settings.SourceControlAiActionRecipeDefaults.ee0e5c2a48',
            'Use default agent'
          )}
        </Button>
      ) : !selectedAgent ? (
        <p className="text-2xs text-muted-foreground">
          {translate(
            'auto.components.settings.SourceControlAiActionRecipeDefaults.ee0e5c2a48',
            'Use default agent'
          )}
        </p>
      ) : null}
    </div>
  )
}
