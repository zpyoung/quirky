import {
  isConfiguredTerminalLimit,
  type TerminalLimitStatus
} from '../../shared/terminal-limit-policy'
import { TERMINAL_LIMIT_CHANGED, type HostTerminalPolicy } from './host-terminal-policy'

/** Older daemons reject these requests as unknown; they still serve the existing protocol. */
export function answerTerminalLimitRequest(
  request: { type: string; payload?: unknown },
  policy: HostTerminalPolicy | undefined,
  daemonNonce: string | null,
  isCurrent: () => boolean,
  onSaved: () => void,
  terminalsInUse?: () => number
): Promise<TerminalLimitStatus> | undefined {
  if (
    !policy ||
    !daemonNonce ||
    (request.type !== 'terminalLimitStatus' && request.type !== 'setTerminalLimit')
  ) {
    return undefined
  }
  if (!isCurrent()) {
    throw new Error(TERMINAL_LIMIT_CHANGED)
  }
  if (request.type === 'terminalLimitStatus') {
    return policy
      .status(daemonNonce, isCurrent)
      .then((status) => (terminalsInUse ? { ...status, terminalsInUse: terminalsInUse() } : status))
  }
  const update = request.payload
  if (
    typeof update !== 'object' ||
    update === null ||
    !('maxTerminals' in update) ||
    !isConfiguredTerminalLimit(update.maxTerminals) ||
    !('daemonNonce' in update) ||
    update.daemonNonce !== daemonNonce
  ) {
    throw new Error(TERMINAL_LIMIT_CHANGED)
  }
  return policy.save(update.maxTerminals, daemonNonce, isCurrent).then((status) => {
    onSaved()
    return status
  })
}
