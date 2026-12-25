import { readAgentSessionLaunchBounds } from '../../../shared/agent-session-launch-bounds'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { isAvatarSession } from '../../avatar/avatar-launch-binding'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'

/** Another owner decides what a worker, a peer or the avatar goes on with. A chat that this build
 *  can't tell the bounds of would lose them in a new one. */
export function canStartFresh(
  { adapter, hasOpenDispatch }: Pick<StructuredAgentSessionHostDeps, 'adapter' | 'hasOpenDispatch'>,
  record: AgentSessionRecord
): boolean {
  const standing = adapter.contextStanding?.(record.sessionId, record.provider)
  return (
    standing !== undefined &&
    standing.state !== 'unsupported' &&
    record.peerOf === undefined &&
    readAgentSessionLaunchBounds(record) !== 'unreadable' &&
    !isAvatarSession(record.sessionId) &&
    hasOpenDispatch?.(record) !== true
  )
}
