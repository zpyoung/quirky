import type { getAgentCatalog } from '@/lib/agent-catalog'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import type {
  AgentLaunchOptionSelection,
  AgentLaunchOverrides
} from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { useAppStore } from '@/store'
import type { useRepoById } from '@/store/selectors'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { SourceControlAgentActionDeliveryPlanState } from './SourceControlAgentActionDialogForm'

export type SourceControlAgentScopeNote = {
  effectiveAgentLabel: string
  globalAgentLabel: string
}

export type UseSourceControlAgentActionDialogResult = {
  handleOpenChange: (nextOpen: boolean) => void
  shouldRenderDialog: boolean
  agentScopeNote: SourceControlAgentScopeNote | null
  agentOptions: ReturnType<typeof getAgentCatalog>
  selectedAgent: TuiAgent | null
  target?: AgentDetectionTarget
  statusCopy: string | null
  agentArgs?: string
  /** False when this launch would be a structured native chat session, which reads no CLI arguments. */
  agentArgsApply: boolean
  launchOptions: AgentLaunchOptionSelection
  commandTemplate: string
  saveLaunchRecipe: boolean
  saveTargetValue: string
  saveTargets: { value: string; label: string }[]
  settings: ReturnType<typeof useAppStore.getState>['settings']
  repo: ReturnType<typeof useRepoById>
  deliveryPlan: SourceControlAgentActionDeliveryPlanState
  canStart: boolean
  isStarting: boolean
  onSelectedAgentChange: (agent: TuiAgent | null, options?: AgentLaunchOptionSelection) => void
  onLaunchOverridesChange: (
    updater: (current: AgentLaunchOverrides) => AgentLaunchOverrides
  ) => void
  onCommandTemplateChange: (value: string) => void
  onSaveLaunchRecipeChange: (value: boolean) => void
  onSaveAgentDefaultChange: (value: string) => void
  handleStart: () => Promise<void>
}
