import type { PermissionMode, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudePendingPrompt } from './claude-prompt-registry'
import { readClaudeFrameString } from './claude-structured-init-proof'
import type { ClaudeSession } from './claude-structured-session-state'

/** The approval mode this child's first init reported; anything else asks for each edit. */
export function claudePlanApprovalMode(init: Record<string, unknown> | undefined): PermissionMode {
  const mode = (init ? readClaudeFrameString(init, 'permissionMode') : null) ?? 'default'
  switch (mode) {
    case 'default':
    case 'acceptEdits':
    case 'dontAsk':
    case 'auto':
    case 'bypassPermissions':
      return mode
    default:
      return 'default'
  }
}

function logPlanExitFailure(error: unknown): void {
  try {
    console.warn('[claude] leaving Plan mode after an approved plan failed:', error)
  } catch {
    // The approval stands whatever happens to this log line.
  }
}

/** Claude stays in plan mode after an approved ExitPlanMode until told, so it can't carry the plan
 *  out. The request is written before the allow and never awaited, so its failure can't hold or
 *  reject the approval. */
export function leaveClaudePlanModeOnApproval(
  session: Pick<ClaudeSession, 'launchPermissionMode'> & {
    connection: Pick<ClaudeSession['connection'], 'setPermissionMode'>
  },
  prompt: Pick<ClaudePendingPrompt, 'toolName'>,
  reply: PermissionResult
): void {
  if (prompt.toolName !== 'ExitPlanMode' || reply.behavior !== 'allow') {
    return
  }
  try {
    session.connection
      .setPermissionMode(session.launchPermissionMode ?? 'default')
      .catch(logPlanExitFailure)
  } catch (error) {
    logPlanExitFailure(error)
  }
}
