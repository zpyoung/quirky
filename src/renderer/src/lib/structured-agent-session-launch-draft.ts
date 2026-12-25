import {
  clearNativeChatComposerDraftIfUnchanged,
  structuredAgentSessionDraftScopeKey
} from '@/components/native-chat/native-chat-composer-draft-store'
import {
  appendNativeChatDraftCache,
  readNativeChatDraftCache
} from '@/components/native-chat/native-chat-draft-cache'
import type { StructuredAgentSessionLaunchIntent } from './launch-structured-agent-session'
import type { StructuredAgentLaunchOptions } from './structured-agent-session-launch-callers'

/** Puts an unsent launch prompt in the chat's composer. `seeded` is the composer's text while only
 *  this launch has written it, returned updated, so a cancel never removes what the user typed. */
export function seedStructuredAgentLaunchDraft(
  intent: Pick<StructuredAgentSessionLaunchIntent, 'sessionId' | 'worktreeId' | 'executionHostId'>,
  options: StructuredAgentLaunchOptions,
  seeded = ''
): string {
  if (options.promptDelivery !== 'draft' || !options.prompt) {
    return seeded
  }
  const scopeKey = structuredAgentSessionDraftScopeKey(intent.sessionId)
  const before = readNativeChatDraftCache(scopeKey)
  // Why an explicit owner: the chat has no tab yet to resolve one from.
  appendNativeChatDraftCache(scopeKey, options.prompt, {
    workspaceId: intent.worktreeId,
    executionHostId: intent.executionHostId
  })
  return before === seeded ? readNativeChatDraftCache(scopeKey) : seeded
}

export function clearStructuredAgentLaunchDraft(sessionId: string, seeded: string): void {
  clearNativeChatComposerDraftIfUnchanged(structuredAgentSessionDraftScopeKey(sessionId), {
    text: seeded,
    images: []
  })
}
