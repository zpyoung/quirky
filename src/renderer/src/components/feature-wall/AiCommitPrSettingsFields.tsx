import type { JSX } from 'react'
import AgentLaunchPicker, { type AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { CUSTOM_PROMPT_PLACEHOLDER } from '../../../../shared/commit-message-prompt'
import { listCommitMessageAgentCapabilities } from '../../../../shared/commit-message-agent-spec'
import type { CommitMessageAiSettings } from '../../../../shared/commit-message-ai-types'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { translate } from '@/i18n/i18n'
import type { TextGenerationRecipeOverrides } from './fork-automation-launch-settings/text-generation-recipe-overrides'
import { RecipeOverrideNote } from './fork-automation-launch-settings/RecipeOverrideNote'

export function AiCommitPrSettingsFields({
  config,
  portalRoot,
  pick,
  unsupportedAgentLabel,
  recipeOverrides,
  onPick,
  writeConfig
}: {
  config: CommitMessageAiSettings
  portalRoot: HTMLElement | null
  pick: AgentLaunchPick
  unsupportedAgentLabel: string | null
  recipeOverrides: TextGenerationRecipeOverrides
  onPick: (pick: AgentLaunchPick) => void
  writeConfig: (patch: Partial<CommitMessageAiSettings>) => void
}): JSX.Element {
  const supported = listCommitMessageAgentCapabilities()
  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-3">
        <Label htmlFor="feature-wall-ai-author-agent" className="text-xs">
          {translate('auto.components.feature.wall.AiCommitPrSettingsCard.29d119fe95', 'Agent')}
        </Label>
        <AgentLaunchPicker
          textTask
          portalContainer={portalRoot}
          id="feature-wall-ai-author-agent"
          agents={getAgentCatalog().filter(({ id }) =>
            supported.some(({ id: supportedId }) => id === supportedId)
          )}
          value={pick}
          onValueChange={onPick}
        />
        {unsupportedAgentLabel && (
          <p className="col-start-2 text-2xs text-muted-foreground">
            {unsupportedAgentLabel}{' '}
            {translate(
              'auto.components.feature.wall.AiCommitPrSettingsCard.4d9b6d84df',
              'unsupported. Choose Claude, Codex, or Custom.'
            )}
          </p>
        )}
        <div className="col-start-2 space-y-1">
          <RecipeOverrideNote actionIds={recipeOverrides.modelOverriddenBy} />
          {recipeOverrides.thinkingOverriddenBy.join() !==
            recipeOverrides.modelOverriddenBy.join() && (
            <RecipeOverrideNote actionIds={recipeOverrides.thinkingOverriddenBy} />
          )}
        </div>
      </div>
      {pick.agent === 'custom' && (
        <div className="space-y-1.5">
          <Label htmlFor="feature-wall-ai-commit-custom-command" className="text-xs">
            {translate(
              'auto.components.feature.wall.AiCommitPrSettingsCard.9ee54037a4',
              'Custom command'
            )}
          </Label>
          <Input
            id="feature-wall-ai-commit-custom-command"
            value={config.customAgentCommand}
            onChange={(event) => writeConfig({ customAgentCommand: event.target.value })}
            placeholder={translate(
              'auto.components.feature.wall.AiCommitPrSettingsCard.8d4152701a',
              'e.g. ollama run llama3.1 {{value0}}',
              { value0: CUSTOM_PROMPT_PLACEHOLDER }
            )}
            spellCheck={false}
            className="h-8 font-mono text-xs"
          />
        </div>
      )}
    </div>
  )
}
