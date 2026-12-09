import { useCallback, useMemo, useState } from 'react'
import type { AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import type { CommitMessageAiSettings } from '../../../../shared/commit-message-ai-types'
import {
  CUSTOM_AGENT_ID,
  getCommitMessageAgentCapability,
  resolveCommitMessageAgentChoice
} from '../../../../shared/commit-message-agent-spec'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../shared/commit-message-host-key'
import {
  clearSourceControlAiModelChoiceForHost,
  readSourceControlAiModelChoiceForHost,
  selectSourceControlAiModelChoiceForHost
} from '../../../../shared/source-control-ai-model-selection'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { getAgentLabel } from '@/lib/agent-catalog'
import { useAppStore } from '@/store'
import { describeTextGenerationRecipeOverrides } from './fork-automation-launch-settings/text-generation-recipe-overrides'
import type { TextGenerationRecipeOverrides } from './fork-automation-launch-settings/text-generation-recipe-overrides'
import {
  EMPTY_COMMIT_MESSAGE_AI_SETTINGS,
  readCommitMessageAiSettings,
  seedCommitMessageAiEnablePatch
} from './ai-commit-pr-settings-helpers'

export type AiCommitPrSettingsViewModel = {
  config: CommitMessageAiSettings
  portalRoot: HTMLElement | null
  setPortalHost: (node: HTMLDivElement | null) => void
  pick: AgentLaunchPick
  unsupportedAgentLabel: string | null
  recipeOverrides: TextGenerationRecipeOverrides
  toggleAi: () => void
  onPick: (value: AgentLaunchPick) => void
  writeConfig: (patch: Partial<CommitMessageAiSettings>) => void
}

export function useAiCommitPrSettings(): AiCommitPrSettingsViewModel {
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null)
  const setPortalHost = useCallback((node: HTMLDivElement | null) => {
    setPortalRoot(
      node?.closest<HTMLElement>('[data-onboarding-overlay], [data-slot="dialog-content"]') ?? node
    )
  }, [])
  const config = settings ? readCommitMessageAiSettings(settings) : EMPTY_COMMIT_MESSAGE_AI_SETTINGS
  const recipeOverrides = useMemo(() => describeTextGenerationRecipeOverrides(settings), [settings])
  const resolved = resolveCommitMessageAgentChoice(
    config.agentId,
    settings?.defaultTuiAgent,
    settings?.disabledTuiAgents
  )
  const supported =
    isTuiAgent(resolved) && getCommitMessageAgentCapability(resolved) ? resolved : null
  const model = supported
    ? readSourceControlAiModelChoiceForHost(config, LOCAL_COMMIT_MESSAGE_HOST_KEY, supported)
    : undefined
  const effort = model ? config.selectedThinkingByModel[model] : undefined
  const pick: AgentLaunchPick = {
    agent: resolved === CUSTOM_AGENT_ID ? 'custom' : supported,
    ...(model ? { overrides: { model, ...(effort ? { optionValues: { effort } } : {}) } } : {})
  }
  const unsupported =
    resolved === CUSTOM_AGENT_ID || supported
      ? null
      : (resolved ?? (!config.agentId ? settings?.defaultTuiAgent : null))
  const writeConfig = (patch: Partial<CommitMessageAiSettings>): void => {
    if (settings) {
      void updateSettings({ commitMessageAi: { ...config, ...patch } })
    }
  }
  const onPick = ({ agent, overrides }: AgentLaunchPick): void => {
    if (agent === 'custom') {
      writeConfig({ agentId: CUSTOM_AGENT_ID })
      return
    }
    if (!isTuiAgent(agent) || !getCommitMessageAgentCapability(agent)) {
      return
    }
    const pickedModel = overrides?.model
    const nextChoice = pickedModel
      ? selectSourceControlAiModelChoiceForHost(
          config,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          agent,
          pickedModel
        )
      : clearSourceControlAiModelChoiceForHost(config, LOCAL_COMMIT_MESSAGE_HOST_KEY, agent)
    const selectedThinkingByModel = { ...config.selectedThinkingByModel }
    if (pickedModel) {
      const pickedEffort = overrides?.optionValues?.effort
      if (typeof pickedEffort === 'string') {
        selectedThinkingByModel[pickedModel] = pickedEffort
      } else {
        delete selectedThinkingByModel[pickedModel]
      }
    }
    writeConfig({
      agentId: agent,
      selectedModelByAgent: nextChoice?.selectedModelByAgent ?? {},
      selectedModelByAgentByHost: nextChoice?.selectedModelByAgentByHost,
      selectedThinkingByModel
    })
  }
  const toggleAi = (): void => {
    if (config.enabled) {
      writeConfig({ enabled: false })
    } else {
      writeConfig(
        resolved
          ? seedCommitMessageAiEnablePatch(config, resolved)
          : { enabled: true, agentId: null }
      )
    }
  }
  return {
    config,
    portalRoot,
    setPortalHost,
    pick,
    recipeOverrides,
    toggleAi,
    onPick,
    writeConfig,
    unsupportedAgentLabel: isTuiAgent(unsupported) ? getAgentLabel(unsupported) : null
  }
}
