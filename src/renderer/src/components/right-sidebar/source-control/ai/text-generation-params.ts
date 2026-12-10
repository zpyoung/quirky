import {
  CUSTOM_AGENT_ID,
  getCommitMessageAgentCapability,
  isCustomAgentId
} from '../../../../../../shared/commit-message-agent-spec'
import type { AgentLaunchOptionSelection } from '../../../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { normalizeAgentLaunchOverrides } from '../../../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { ResolvedSourceControlAiGenerationParams } from '../../../../../../shared/source-control-ai'
import { materializeSourceControlTextGenerationParams } from '../../../../../../shared/fork-automation-launch-settings/source-control-text-launch-args'
import type { GlobalSettings } from '../../../../../../shared/global-settings-types'

export type CommitMessageGenerationAgentChoice =
  | ResolvedSourceControlAiGenerationParams['agentId']
  | ''

export function buildCommitMessageGenerationParams(args: {
  agentId: CommitMessageGenerationAgentChoice
  commandTemplate: string
  agentArgs?: string
  launchOptions?: AgentLaunchOptionSelection
  baseParams: ResolvedSourceControlAiGenerationParams | null
  settings: Pick<GlobalSettings, 'agentCmdOverrides' | 'agentLaunchDefaults'> | null | undefined
  customAgentCommand?: string
}): ResolvedSourceControlAiGenerationParams | null {
  if (!args.agentId) {
    return null
  }
  if (isCustomAgentId(args.agentId)) {
    return {
      agentId: CUSTOM_AGENT_ID,
      model: '',
      customPrompt: args.baseParams?.customPrompt,
      commandInputTemplate: args.commandTemplate,
      ...(args.agentArgs !== undefined
        ? { agentArgs: args.agentArgs, recipeAgentArgs: args.agentArgs }
        : {}),
      customAgentCommand: args.baseParams?.customAgentCommand ?? args.customAgentCommand ?? ''
    }
  }
  const capability = getCommitMessageAgentCapability(args.agentId)
  if (!capability) {
    return null
  }
  const launchOptions = normalizeAgentLaunchOverrides(args.launchOptions)
  const sameResolvedAgent = args.baseParams?.agentId === args.agentId
  const defaults = args.settings?.agentLaunchDefaults?.[args.agentId]
  const modelId =
    sameResolvedAgent && args.baseParams?.model
      ? args.baseParams.model
      : (defaults?.model ?? capability.defaultModelId)
  const model = capability.models.find((candidate) => candidate.id === modelId)
  const defaultEffort =
    !defaults?.model || defaults.model === modelId ? defaults?.optionValues?.effort : undefined
  const thinkingLevel =
    sameResolvedAgent && args.baseParams?.thinkingLevel
      ? args.baseParams.thinkingLevel
      : typeof defaultEffort === 'string'
        ? defaultEffort
        : model?.defaultThinkingLevel
  const agentCommandOverride = args.settings?.agentCmdOverrides?.[args.agentId]?.trim()
  const customAgentCommand = args.baseParams?.customAgentCommand ?? args.customAgentCommand
  return materializeSourceControlTextGenerationParams({
    agentId: args.agentId,
    model: modelId,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    commandInputTemplate: args.commandTemplate,
    ...(args.agentArgs !== undefined ? { agentArgs: args.agentArgs } : {}),
    ...(launchOptions ? { launchOptions } : {}),
    ...(customAgentCommand ? { customAgentCommand } : {}),
    ...(agentCommandOverride ? { agentCommandOverride } : {})
  })
}
