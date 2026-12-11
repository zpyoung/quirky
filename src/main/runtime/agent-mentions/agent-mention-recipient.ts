// `quirky orchestration send --to @neon`: an `@name` that is a handle, not a group, is mail to that
// agent's own address. Group names are reserved, so `@all` and friends never reach here.

import { normalizeAgentMentionHandle } from '../../../shared/agent-mention-handle'
import { QUIRKY_SESSION_ADDRESS_PREFIX } from '../../../shared/quirky-session-address'
import type { AgentMentionDirectory } from './agent-mention-directory'

/** The mail address `to` names when it is `@<handle>`; anything else is returned unchanged. */
export async function rewriteAgentMentionRecipient(
  to: string | undefined,
  directory: () => Promise<AgentMentionDirectory>,
  mode?: 'exact-chat'
): Promise<string | undefined> {
  if (!to?.startsWith('@') || to.includes(':')) {
    return to
  }
  const handle = normalizeAgentMentionHandle(to)
  if (!handle) {
    return to
  }
  const owner = await (await directory()).ownerOf(handle, mode)
  if (!owner) {
    return to
  }
  return owner.kind === 'structured'
    ? `${QUIRKY_SESSION_ADDRESS_PREFIX}${owner.sessionId}`
    : owner.terminalHandle
}
