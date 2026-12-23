import { pluginAgentId } from '../../../../shared/plugins/plugin-agent-id'

const PI_BOLT_AGENT_ID = pluginAgentId('quirky.pi-bolt', 'pi-bolt')

/** Whether this chat's turns are snapshotted before dispatch and can be reviewed and reverted.
 *  Every other agent keeps the plain Changes card, with its timing and cost. */
export function isTurnReviewChat(provider: string | undefined): boolean {
  return provider === PI_BOLT_AGENT_ID
}
