import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

/** Whether this chat's turns are snapshotted before dispatch and can be reviewed and reverted.
 *  Every other agent keeps the plain Changes card, with its timing and cost. */
export function isTurnReviewChat(provider: string | undefined): boolean {
  return provider === PI_BOLT_AGENT_ID
}
