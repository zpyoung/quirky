import {
  formatQuirkySessionAddress,
  isQuirkySessionId,
  parseQuirkySessionAddress,
  QUIRKY_SESSION_ADDRESS_PREFIX
} from '../../../../shared/quirky-session-address'
import { isProtectedAvatarSession } from '../../../avatar/avatar-session-identity'
import { canonicalQuirkySessionId } from '../../orchestration/canonical-quirky-session-id'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  lookupQuirkyAgentSession,
  structuredSessionMailReach
} from '../../orchestration/structured-session-mail-address'
import { isTerminalAgentSessionId } from '../../terminal/identity/terminal-agent-session-id'
import type { RpcContext } from '../core'

type TargetRuntime = Pick<
  RpcContext['runtime'],
  'openAgentSessionRecordStore' | 'getExistingOrchestrationDb' | 'resolveTerminalAgentSession'
>

type SendTarget = { quirkySessionId: string; worktreeId: string } & (
  | { kind: 'chat'; sessionId: string }
  | { kind: 'terminal'; handle: string }
)

export async function resolveAgentSendTarget(
  runtime: TargetRuntime,
  input: string
): Promise<SendTarget> {
  const bare = input.startsWith(QUIRKY_SESSION_ADDRESS_PREFIX)
    ? input.slice(QUIRKY_SESSION_ADDRESS_PREFIX.length)
    : input
  if (bare.startsWith('term_') || bare.startsWith('structworker_')) {
    throw new OrchestrationError(
      'agent_terminal_handle',
      'Pass a Quirky session ID, not a terminal handle. See quirky terminal list or quirky chat list.'
    )
  }
  if (isTerminalAgentSessionId(bare)) {
    const terminal = runtime.resolveTerminalAgentSession(bare)
    if (!terminal) {
      throw unavailable(
        'That terminal agent is not live on this host. Check quirky terminal list against the host that launched it.'
      )
    }
    return { kind: 'terminal', quirkySessionId: bare, ...terminal }
  }
  const store = await runtime.openAgentSessionRecordStore()
  const found = lookupQuirkyAgentSession(store, bare)
  if (found.kind === 'provider-id' && isQuirkySessionId(found.quirkySessionId)) {
    const address = formatQuirkySessionAddress(
      canonicalQuirkySessionId(found.quirkySessionId, store)
    )
    throw new OrchestrationError(
      'agent_provider_id',
      `That is the provider's conversation ID. Use ${address}.`
    )
  }
  const id = input.startsWith(QUIRKY_SESSION_ADDRESS_PREFIX)
    ? parseQuirkySessionAddress(input)
    : isQuirkySessionId(bare)
      ? bare
      : null
  if (!id) {
    throw new OrchestrationError(
      'agent_invalid_id',
      'Pass a Quirky session ID from quirky chat list or quirky terminal list.'
    )
  }
  if (found.kind !== 'found') {
    throw new OrchestrationError(
      'agent_unknown',
      'No agent has that Quirky session ID on this host. If it runs on a paired host, add --environment <host>.'
    )
  }
  const reach = structuredSessionMailReach(
    store,
    found.record,
    runtime.getExistingOrchestrationDb()
  )
  if (reach.kind !== 'reachable') {
    throw unavailable(
      reach.kind === 'other-host'
        ? 'This agent runs on another host. Select that host with --environment <host>.'
        : 'This chat is closed or its current conversation could not be verified.'
    )
  }
  const root = canonicalQuirkySessionId(id, store)
  const { sessionId, location } = reach.session
  if (
    isProtectedAvatarSession(root) ||
    isProtectedAvatarSession(sessionId) ||
    sessionId.startsWith('bot-group-')
  ) {
    throw unavailable('Send to this chat through its own conversation surface.')
  }
  return { kind: 'chat', quirkySessionId: root, sessionId, worktreeId: location.workspaceId }
}

function unavailable(message: string): OrchestrationError {
  return new OrchestrationError('agent_unavailable', message)
}
