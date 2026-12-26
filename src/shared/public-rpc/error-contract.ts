/**
 * The public CLI/API error vocabulary: eight stable codes with fixed exit codes, plus the mapping
 * from the legacy codes the runtime already throws. Agents branch on `code`; `reason` keeps the
 * legacy detail.
 */

import { AGENT_MENTION_ERROR_CODES as MENTION } from '../agent-mention-types'

export type StableErrorCode =
  | 'internal'
  | 'invalid_argument'
  | 'not_found'
  | 'needs_confirmation'
  | 'conflict'
  | 'unavailable'
  | 'timeout'
  | 'unauthorized'

export const EXIT_CODE: Record<StableErrorCode, 1 | 2 | 3 | 4 | 5 | 6> = {
  internal: 1,
  invalid_argument: 2,
  not_found: 3,
  needs_confirmation: 4,
  conflict: 5,
  unavailable: 6,
  timeout: 6,
  unauthorized: 6
}

/** A suggested follow-up command an agent can run after a failure. */
export type NextStep = { command: string; why: string }

function isStableErrorCode(code: string): code is StableErrorCode {
  return Object.hasOwn(EXIT_CODE, code)
}

type ErrorAlias = { code: StableErrorCode; reason?: string }
const aliases = new Map<string, ErrorAlias>()

function registerAliases(code: StableErrorCode, names: readonly string[], reason?: string): void {
  const alias = { code, reason }
  for (const name of names) {
    aliases.set(name, alias)
  }
}

registerAliases('invalid_argument', [
  'invalid_spec',
  'invalid_patch',
  'invalid-spec',
  'version-required',
  'plugin_agent_chat_only',
  MENTION.handleInvalid,
  MENTION.handleReserved,
  MENTION.self,
  MENTION.textEmpty,
  MENTION.senderUnknown
])
registerAliases('not_found', [
  'selector_not_found',
  'repo_not_found',
  'run_not_found',
  'task_not_found',
  'terminal_not_found',
  'tab_not_found',
  MENTION.handleUnknown,
  MENTION.replyUnknown
])
registerAliases('unavailable', [
  'runtime_unavailable',
  'no_active_terminal',
  'renderer_unavailable',
  'plugin_approval_unavailable',
  MENTION.targetUnreachable,
  MENTION.targetUnsupported,
  MENTION.undelivered
])
registerAliases(
  'unavailable',
  ['method_not_found', 'capability_unsupported', 'method_not_supported'],
  'capability_missing'
)
registerAliases('timeout', ['runtime_timeout'])
registerAliases('unauthorized', [
  'forbidden',
  'runtime_access_denied',
  'scope_denied',
  // not conflict: its generic next step says retry, and these refusals tell the agent to stop and ask the user
  MENTION.loopGuard,
  MENTION.rateLimited,
  'loop_start_refused'
])
registerAliases('needs_confirmation', ['confirmation_required'])
registerAliases('conflict', [
  'selector_ambiguous',
  'terminal_handle_stale',
  'stale_delivery',
  'plugin_agent_busy',
  'plugin_approval_stale',
  MENTION.handleTaken
])

/**
 * Maps any code the runtime or CLI emits to a stable code and a reason. Stable codes map to
 * themselves with the code as reason; unknown codes become `internal` and keep the original code
 * as the reason so nothing is lost.
 */
export function normalizeErrorCode(code: string): { code: StableErrorCode; reason: string } {
  const legacy = aliases.get(code)
  if (legacy) {
    return { code: legacy.code, reason: legacy.reason ?? code }
  }
  if (isStableErrorCode(code)) {
    return { code, reason: code }
  }
  return { code: 'internal', reason: code }
}

const CODES_REQUIRING_NEXT: ReadonlySet<StableErrorCode> = new Set([
  'not_found',
  'needs_confirmation',
  'conflict',
  'unavailable'
])

/** Whether an error with this code must carry a non-empty `next` step. */
export function requiresNext(code: StableErrorCode): boolean {
  return CODES_REQUIRING_NEXT.has(code)
}
