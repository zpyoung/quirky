import type {
  AgentJournalCursor,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type {
  AgentSessionStatusEvent,
  AgentSessionSubscribeEvent,
  AgentSessionTurnCompletionEvent
} from '../../../shared/agent-session-wire'
import type { AgentSessionConversationOutline } from '../../../shared/agent-session-conversation-outline'
import type {
  AgentSessionRewindCheckpointAvailability,
  AgentSessionRewindFilesOutcome
} from '../../../shared/agent-session-rewind'
import { AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS } from '../../../shared/agent-session-conversation-command'
import {
  AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY,
  AGENT_SESSION_CONVERSATION_OUTLINE_RUNTIME_CAPABILITY,
  AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY,
  AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_RUNTIME_CAPABILITY,
  AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLI_SOURCE_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY,
  type RuntimeCapability
} from '../../../shared/protocol-version'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from '../../../shared/agent-session-create-capabilities'
import {
  AGENT_SESSION_READ_POSITION_RUNTIME_CAPABILITY,
  AgentSessionMarkReadReplySchema,
  AgentSessionReadPositionReplySchema,
  type AgentSessionMarkReadReply,
  type AgentSessionReadPosition,
  type AgentSessionReadPositionReply
} from '../../../shared/agent-session-read-position'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown
} from './local-runtime-capabilities'
import { subscribeRuntimeRpc } from './runtime-rpc-subscribe'
/** Read a capability through the runtime's existing status cache. A failed/unknown
 *  probe is treated as legacy so a newer call is never made before the host has
 *  proved it understands it. */
async function structuredAgentSessionHostSupports(
  target: RuntimeClientTarget,
  capability: RuntimeCapability
): Promise<boolean> {
  try {
    if (target.kind === 'local') {
      const known = readLocalRuntimeCapabilitiesOrUnknown()
      const capabilities = known ?? (await ensureLocalRuntimeCapabilities())
      return capabilities?.includes(capability) === true
    }
    return await runtimeEnvironmentSupportsCapability(target.environmentId, capability)
  } catch {
    return false
  }
}

/** Whether the host advertises `capability`, for a caller that retries: a probe that fails or has
 *  not answered rejects rather than reading as unsupported, so only a host that answered without
 *  the capability resolves false. */
async function structuredAgentSessionHostProvenSupports(
  target: RuntimeClientTarget,
  capability: RuntimeCapability
): Promise<boolean> {
  if (target.kind === 'local') {
    const capabilities =
      readLocalRuntimeCapabilitiesOrUnknown() ?? (await ensureLocalRuntimeCapabilities())
    if (capabilities === null) {
      throw new Error('The local runtime has not reported its capabilities.')
    }
    return capabilities.includes(capability)
  }
  return runtimeEnvironmentSupportsCapability(target.environmentId, capability)
}

export function supportsStructuredAgentSessionInteractionMode(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(
    target,
    AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY
  )
}

export function supportsStructuredAgentSessionPromptCancel(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(target, AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY)
}

export function supportsStructuredAgentSessionCreateMessage(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(target, AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY)
}

export function supportsStructuredAgentSessionCliSource(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(
    target,
    STRUCTURED_AGENT_SESSION_CLI_SOURCE_RUNTIME_CAPABILITY
  )
}

/** Whether the host writes no row for a Stop that stopped nothing, so a repeated Stop is quiet. */
export function supportsStructuredAgentSessionQuietRepeatedStop(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(target, AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY)
}

export function supportsStructuredAgentSessionQuestionAnswers(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(
    target,
    AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY
  )
}

/** Null when the host predates the outline, without calling it. A failed read
 *  rejects, so the caller can retry it; the rail maps loaded messages meanwhile. */
export async function readStructuredAgentSessionConversationOutline(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<AgentSessionConversationOutline | null> {
  if (
    !(await structuredAgentSessionHostSupports(
      target,
      AGENT_SESSION_CONVERSATION_OUTLINE_RUNTIME_CAPABILITY
    ))
  ) {
    return null
  }
  return callRuntimeRpc<AgentSessionConversationOutline>(
    target,
    'agentSession.conversationOutline',
    { sessionId }
  )
}

export function supportsStructuredAgentSessionItemDetail(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(target, AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY)
}

/** One item whole, as the host keeps it; null when the host no longer has it. Call only after
 *  `supportsStructuredAgentSessionItemDetail`; a failed read rejects. */
export async function readStructuredAgentSessionItem(
  target: RuntimeClientTarget,
  sessionId: string,
  itemId: string
): Promise<AgentJournalRenderItem | null> {
  const result = await callRuntimeRpc<{ item: AgentJournalRenderItem | null }>(
    target,
    'agentSession.item',
    { sessionId, itemId }
  )
  return result?.item ?? null
}

/** Whether a rewind to this message can also restore the workspace files. Null when the host
 *  predates file rewind, without calling it. A failed read rejects. */
export async function readStructuredAgentSessionRewindCheckpoint(
  target: RuntimeClientTarget,
  sessionId: string,
  itemId: string,
  signal?: AbortSignal
): Promise<AgentSessionRewindCheckpointAvailability | null> {
  if (
    !(await structuredAgentSessionHostSupports(
      target,
      AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY
    ))
  ) {
    return null
  }
  return callRuntimeRpc<AgentSessionRewindCheckpointAvailability>(
    target,
    'agentSession.rewindCheckpoint',
    { sessionId, itemId },
    signal ? { signal } : {}
  )
}

/** Puts back the files the chat's latest file rewind replaced. Only offered after a rewind that
 *  restored files, which only a host advertising file rewind does. */
export function undoStructuredAgentSessionRewindFiles(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<AgentSessionRewindFilesOutcome> {
  return callRuntimeRpc<AgentSessionRewindFilesOutcome>(target, 'agentSession.undoRewindFiles', {
    sessionId
  })
}

const STRUCTURED_AGENT_SESSION_METHOD_TIMEOUT_MS: ReadonlyMap<string, number> = new Map([
  ['agentSession.conversationCommand', AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS],
  // The host may start an agent at rest before rewinding it, as it does for a command.
  ['agentSession.rewind', 195_000],
  // A waiting catalog read lasts as long as the host's listing: Claude's is 60 s, after up to 15 s
  // for an account switch to settle and 5 s of login-shell environment.
  ['agentSession.modelCatalog', 90_000],
  ['agentSession.sleepWorkspace', 120_000]
])

export async function callStructuredAgentSession<TResult>(
  target: RuntimeClientTarget,
  method: string,
  params?: unknown,
  /** For a caller that checked the remote host's compatibility itself, just before. */
  options: { skipCompatibilityCheck?: true } = {}
): Promise<TResult> {
  if (
    method === 'agentSession.rewind' &&
    target.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      AGENT_SESSION_REWIND_RUNTIME_CAPABILITY
    ))
  ) {
    throw new Error('Rewinding requires a newer Quirky server. Update the server and try again.')
  }
  const timeoutMs = STRUCTURED_AGENT_SESSION_METHOD_TIMEOUT_MS.get(method)
  return timeoutMs === undefined && !options.skipCompatibilityCheck
    ? callRuntimeRpc<TResult>(target, method, params)
    : callRuntimeRpc<TResult>(target, method, params, {
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...options
      })
}

async function subscribeStructuredAgentSessionMethod<TEvent>(
  target: RuntimeClientTarget,
  method: string,
  params: unknown,
  onEvent: (event: TEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeRuntimeRpc(target, method, params, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose frames are TEvent; unchecked as before.
    onEvent: (result) => onEvent(result as TEvent),
    onError,
    onClose
  })
}

export function subscribeStructuredAgentSession(
  target: RuntimeClientTarget,
  params: unknown,
  onEvent: (event: AgentSessionSubscribeEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.subscribe',
    params,
    onEvent,
    onError,
    onClose
  )
}

/** Every structured session's projected status on one runtime, as the host publishes it. */
export function subscribeStructuredAgentSessionStatus(
  target: RuntimeClientTarget,
  onEvent: (event: AgentSessionStatusEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.subscribeStatus',
    {},
    onEvent,
    onError,
    onClose
  )
}

export function supportsStructuredAgentSessionRegenerateName(
  target: RuntimeClientTarget
): Promise<boolean> {
  return structuredAgentSessionHostSupports(
    target,
    STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY
  )
}

/** Asks the owning host to name the chat again; the status feed carries the outcome. */
export async function regenerateStructuredAgentSessionName(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<boolean> {
  try {
    const result = await callRuntimeRpc<{ accepted: boolean }>(
      target,
      'agentSession.regenerateName',
      { sessionId }
    )
    return result.accepted
  } catch (error) {
    console.warn('[structured-session-naming] regenerate failed', error)
    return false
  }
}

/** The user read this chat: the owning host withdraws the phone alerts it pushed for it. An older
 *  host has no such method and is skipped; a failure is bookkeeping and only logged. */
export async function acknowledgeStructuredAgentSessionAttention(
  target: RuntimeClientTarget,
  sessionId: string,
  observedCursor: AgentJournalCursor
): Promise<boolean> {
  const capturedCursor = { ...observedCursor }
  try {
    if (
      !(await structuredAgentSessionHostSupports(
        target,
        AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY
      ))
    ) {
      return false
    }
    const result = await callRuntimeRpc<{ acknowledged: boolean }>(
      target,
      'agentSession.acknowledgeAttention',
      { sessionId, observedCursor: capturedCursor }
    )
    return result.acknowledged
  } catch (error) {
    console.warn('[structured-session-attention] acknowledgement failed', error)
    return false
  }
}

/** The owner's last seen reply in this chat, as the owning host keeps it. Null when the host
 *  answered that it predates read positions, so the caller draws no unread line; a failed read,
 *  or a capability probe that failed, rejects so the caller can ask again. */
export async function readStructuredAgentSessionReadPosition(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<AgentSessionReadPositionReply | null> {
  if (
    !(await structuredAgentSessionHostProvenSupports(
      target,
      AGENT_SESSION_READ_POSITION_RUNTIME_CAPABILITY
    ))
  ) {
    return null
  }
  const reply = await callRuntimeRpc<unknown>(target, 'agentSession.readPosition', { sessionId })
  const parsed = AgentSessionReadPositionReplySchema.safeParse(reply)
  return parsed.success ? parsed.data : { position: null }
}

/** Advances the owner's last seen reply on the owning host and returns the place it now keeps;
 *  null when the host answered that it predates read positions, in which case nothing is sent. A
 *  failed write or capability probe rejects, so the write is tried again. */
export async function markStructuredAgentSessionRead(
  target: RuntimeClientTarget,
  sessionId: string,
  position: AgentSessionReadPosition
): Promise<AgentSessionMarkReadReply | null> {
  if (
    !(await structuredAgentSessionHostProvenSupports(
      target,
      AGENT_SESSION_READ_POSITION_RUNTIME_CAPABILITY
    ))
  ) {
    return null
  }
  const reply = await callRuntimeRpc<unknown>(target, 'agentSession.markRead', {
    sessionId,
    position: { ...position, position: { ...position.position } }
  })
  const parsed = AgentSessionMarkReadReplySchema.safeParse(reply)
  return parsed.success ? parsed.data : { position: null }
}

/** Turns that settle, and prompts raised, from now on. The host sends no snapshot and replays
 *  nothing, so a subscriber that reconnects has missed whatever happened while it was away. */
export function subscribeStructuredAgentSessionTurnCompletions(
  target: RuntimeClientTarget,
  onEvent: (event: AgentSessionTurnCompletionEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.subscribeTurnCompletions',
    // An older host ignores this and sends completions only: it raises no prompt alert, as before.
    { includePrompts: true },
    onEvent,
    onError,
    onClose
  )
}
