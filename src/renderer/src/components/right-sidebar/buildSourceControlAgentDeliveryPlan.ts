import { checkSourceControlAgentActionLaunch } from '@/lib/source-control-agent-action-launch-check'
import { useAppStore } from '@/store'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { translate } from '@/i18n/i18n'
import type { SourceControlAgentActionDeliveryPlanState } from './SourceControlAgentActionDialogForm'
import { buildSourceControlAgentConnectionErrorPlan } from './source-control-agent-action-dialog-support'

type BuildSourceControlAgentDeliveryPlanArgs = {
  selectedAgent: TuiAgent | null
  /** Pi-Bolt launches through the structured chat route, which decides availability itself. */
  selectedPiBolt?: boolean
  commandInput: string
  agentArgs?: string | undefined
  detectedAgents: TuiAgent[]
  connectionUnavailable: boolean
  launchPlatform?: NodeJS.Platform
  /** Why: SSH remotes run the plain `quirky` shim, so the check builds the command they would. */
  isRemote?: boolean
}

/** The dialog's check before it starts an agent: an error the user can fix, else nothing to show. */
export function buildSourceControlAgentDeliveryPlan({
  selectedAgent,
  selectedPiBolt = false,
  commandInput,
  agentArgs,
  detectedAgents,
  connectionUnavailable,
  launchPlatform,
  isRemote
}: BuildSourceControlAgentDeliveryPlanArgs): SourceControlAgentActionDeliveryPlanState {
  if (connectionUnavailable) {
    return buildSourceControlAgentConnectionErrorPlan()
  }
  // Why: the terminal check below builds a CLI startup plan and requires a detected
  // terminal agent; Pi-Bolt has neither, and its chat route refuses on its own when
  // the host cannot run it.
  if (selectedPiBolt) {
    return commandInput.trim()
      ? { status: 'idle' }
      : {
          status: 'error',
          error: translate(
            'auto.lib.source.control.agent.action.plan.46f1a2c9bd',
            'Command input is empty.'
          )
        }
  }
  const settings = useAppStore.getState().settings
  const result = checkSourceControlAgentActionLaunch({
    agent: selectedAgent,
    commandInput,
    agentArgs,
    detectedAgents,
    disabledAgents: settings?.disabledTuiAgents,
    cmdOverrides: settings?.agentCmdOverrides,
    platform: launchPlatform,
    isRemote
  })
  return result.ok ? { status: 'idle' } : { status: 'error', error: result.error }
}
