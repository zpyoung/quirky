import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { getAgentLabel } from '@/lib/agent-catalog'
import type { TuiAgent } from '../../../shared/tui-agent'

export type AgentLaunchRefusal = { kind: 'waiting' } | { kind: 'blocked'; reason: string }

export function agentLaunchWaitingText(): string {
  return translate('auto.components.NewWorkspaceComposerCard.connectingHost', 'Connecting…')
}

export function notifyAgentLaunchRefusal(agent: TuiAgent, refusal: AgentLaunchRefusal): void {
  if (refusal.kind === 'blocked') {
    toast.error(
      translate(
        'components.agentSessionContinuation.launchFailed',
        'Could not start a new {{agent}} session.',
        {
          agent: getAgentLabel(agent)
        }
      ),
      { description: refusal.reason }
    )
  }
}
