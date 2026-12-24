import { TERMINAL_HOST_CAP_HINT } from '../../shared/terminal-spawn-error-copy'
import { AvatarRpcCallError } from './avatar-rpc-port'

export const AVATAR_TERMINAL_LIMIT_CODE = 'terminal_limit'

export const AVATAR_TERMINAL_LIMIT_ADVICE =
  'The limit counts every Quirky open on that computer together, so this one may hold far fewer terminals than the limit. Finished agents keep their terminals until their worktree goes: offer the person worktree.rmBatch for the merged git worktrees, and start this agent with surface "chat", which needs no terminal. worktree.rmBatch never removes a folder workspace, so terminals there are closed by the person.'

/**
 * Tells the avatar that a host refused a new terminal at its shared cap, and what frees room,
 * instead of a bare `runtime_error`. Only for what the avatar reads: the action row keeps the
 * host's own error. Returns null for any other failure.
 */
export function avatarTerminalLimitError(error: AvatarRpcCallError): AvatarRpcCallError | null {
  if (!error.message.includes(TERMINAL_HOST_CAP_HINT)) {
    return null
  }
  return new AvatarRpcCallError(
    AVATAR_TERMINAL_LIMIT_CODE,
    `${TERMINAL_HOST_CAP_HINT} ${AVATAR_TERMINAL_LIMIT_ADVICE}`,
    { unreachable: error.unreachable, data: error.data }
  )
}
