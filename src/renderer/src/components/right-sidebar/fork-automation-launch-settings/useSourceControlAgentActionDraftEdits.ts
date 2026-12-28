import { useCallback, useMemo } from 'react'
import type {
  AgentLaunchOptionSelection,
  AgentLaunchOverrides
} from '../../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { TuiAgent } from '../../../../../shared/tui-agent'
import { agentLaunchOptionSelectionFromOverrides } from '../../settings/source-control-ai-action-recipe-draft'

/**
 * Hold a saved launch-option selection stable across renders. Callers resolve the
 * recipe inline and each resolve returns a fresh clone, so identity-keyed effects
 * would otherwise re-run — and reset the dialog draft — on every parent render.
 */
export function useStableAgentLaunchOptionSelection(
  value: AgentLaunchOptionSelection | null | undefined
): AgentLaunchOptionSelection | null {
  const key = JSON.stringify(value ?? null)
  return useMemo((): AgentLaunchOptionSelection | null => JSON.parse(key), [key])
}

/** Project the structured half of a draft override for save and launch payloads. */
export function useAgentLaunchOptionSelection(
  value: AgentLaunchOverrides
): AgentLaunchOptionSelection {
  return useMemo(() => agentLaunchOptionSelectionFromOverrides(value), [value])
}

/** Reset a planned source-control delivery whenever the agent or its launch overrides change. */
export function useSourceControlAgentActionDraftEdits(args: {
  resetDeliveryPlan: () => void
  setSelectedAgent: (agent: TuiAgent | null) => void
  setSelectedPiBolt: (value: boolean) => void
  setLaunchOverrides: (updater: (current: AgentLaunchOverrides) => AgentLaunchOverrides) => void
}) {
  const { resetDeliveryPlan, setSelectedAgent, setSelectedPiBolt, setLaunchOverrides } = args
  const onSelectedAgentChange = useCallback(
    (
      agent: TuiAgent | null,
      options?: AgentLaunchOptionSelection,
      selectedPiBolt?: boolean
    ): void => {
      setSelectedAgent(agent)
      setSelectedPiBolt(selectedPiBolt === true)
      setLaunchOverrides((current) => ({
        ...(options?.model ? { model: options.model } : {}),
        ...(options?.optionValues ? { optionValues: options.optionValues } : {}),
        ...(current.agentArgs !== undefined ? { agentArgs: current.agentArgs } : {})
      }))
      resetDeliveryPlan()
    },
    [resetDeliveryPlan, setLaunchOverrides, setSelectedAgent, setSelectedPiBolt]
  )
  const onLaunchOverridesChange = useCallback(
    (updater: (current: AgentLaunchOverrides) => AgentLaunchOverrides): void => {
      setLaunchOverrides(updater)
      resetDeliveryPlan()
    },
    [resetDeliveryPlan, setLaunchOverrides]
  )
  return { onSelectedAgentChange, onLaunchOverridesChange }
}
