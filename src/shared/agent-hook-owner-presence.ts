import { parseHookEnvelope, type ParsedHookEnvelope } from './agent-hook-listener/hook-envelope'
import { readFirstString } from './agent-hook-listener/interactive-tool'
import type { AgentHookEventPayload } from './agent-hook-listener/listener-event'
import type { HookListenerState } from './agent-hook-listener/listener-state'
import type { AgentHookSource } from './agent-hook-relay'
import {
  hasOtherAgentProcessOwner,
  isSameAgentProcess,
  readAgentProcessIdentity
} from './agent-process-presence'
import { sameAgentStatusTerminalOwner } from './agent-status-terminal-owner'

/** Identifies another Claude process on the same pane without mistaking real children for owners. */
export function isHookFromOtherClaudeProcess(
  previous: AgentHookEventPayload | undefined,
  envelope: ParsedHookEnvelope
): boolean {
  const owner = previous?.agentPresence
  const sender = readAgentProcessIdentity(envelope.record.agentProcess)
  return Boolean(
    previous &&
    !previous.providerSessionOnly &&
    owner?.agent === 'claude' &&
    owner.process &&
    !owner.ended &&
    sender &&
    !isSameAgentProcess(owner.process, sender) &&
    !readFirstString(envelope.hookPayloadRecord, ['agent_id', 'agentId']) &&
    sameAgentStatusTerminalOwner(
      { connectionId: previous.connectionId ?? null, worktreeId: previous.worktreeId },
      { connectionId: null, worktreeId: envelope.worktreeId }
    )
  )
}

/** Confirm an old owner's exit on its execution host before accepting a replacement. */
export function checkHookOwnerPresence(
  state: HookListenerState,
  source: AgentHookSource,
  body: unknown,
  env: string,
  check: (paneKey: string) => Promise<unknown>
): Promise<unknown> | undefined {
  const envelope = parseHookEnvelope(state, source, body, env)
  if (!envelope) {
    return
  }
  const previous = state.lastStatusByPaneKey.get(envelope.paneKey)
  // A suspended owner may have resumed without emitting another hook.
  const presence = previous?.agentPresence
  if (
    previous &&
    !previous.providerSessionOnly &&
    sameAgentStatusTerminalOwner(
      { connectionId: previous.connectionId ?? null, worktreeId: previous.worktreeId },
      { connectionId: null, worktreeId: envelope.worktreeId }
    ) &&
    (hasOtherAgentProcessOwner(presence && { ...presence, suspended: undefined }, source) ||
      (source === 'claude' && isHookFromOtherClaudeProcess(previous, envelope)))
  ) {
    return check(envelope.paneKey)
  }
  return undefined
}
