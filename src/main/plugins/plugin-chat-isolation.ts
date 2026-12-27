import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import type { SessionAccessSupportResult } from '../../shared/plugins/session-access'
import { CLAUDE_READ_ONLY_TOOLS } from '../claude/claude-isolated-tool-access'
import { admitClaudeIsolation } from '../claude/claude-isolation-admission'
import { workspaceGitOutside } from '../claude/claude-isolated-sandbox'
import {
  agentIsolationProblem,
  agentReadOnlyProblem,
  CLAUDE_ISOLATION_UNPROVEN
} from '../native-chat/agent-isolation-support'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

/** Why a chat with this agent can't start without the person's own settings, or can't be held to
 *  reading, or null when it can. Its launch asks again, and also checks the version of Claude. */
export async function chatAccessProblem(
  runtime: QuirkyRuntimeService,
  { agent, isReadOnly }: { agent: string; isReadOnly: boolean },
  workspace?: string | null
): Promise<string | null> {
  const problem = isReadOnly ? agentReadOnlyProblem(agent) : agentIsolationProblem(agent)
  if (problem) {
    return problem
  }
  const home = await runtime.resolveStructuredAgentAccountHome('claude')
  if (!isLegacyAgentSessionAccountHome(home)) {
    throw new Error("Claude's settings folder is unknown.")
  }
  const admission = await admitClaudeIsolation({
    claudeConfigDir: home.path,
    readsProjectSettings: !isReadOnly,
    ...(workspace ? { workspace } : {})
  })
  return admission.isAdmitted ? null : admission.reason
}

export type RestrictedProblem = {
  code: 'peer_offline' | 'access_unsupported' | 'limit_unsupported'
  reason: string
}

/**
 * Why a plugin's disposable write chat cannot start here, or null when it can. Refused before
 * dispatch, with the reason the caller records: a remote host, a person's own folder, a Git
 * repository held elsewhere, or no cost limit for the agent process to be metered by.
 */
export async function restrictedChatProblem(input: {
  hostId?: string
  selector: string
  costMicros?: number
  workspacePath: string
}): Promise<RestrictedProblem | null> {
  if (input.hostId !== undefined && input.hostId !== 'local') {
    return { code: 'peer_offline', reason: 'A restricted chat only starts on this Mac.' }
  }
  if (input.selector.startsWith('id:folder:')) {
    return {
      code: 'access_unsupported',
      reason: 'A restricted chat starts only in a disposable copy, not in a folder workspace.'
    }
  }
  if (await workspaceGitOutside(input.workspacePath)) {
    return {
      code: 'access_unsupported',
      reason:
        'A restricted chat starts only in a folder that holds its own Git data, not in a worktree of another repository.'
    }
  }
  if (input.costMicros === undefined) {
    return {
      code: 'limit_unsupported',
      reason:
        'A restricted chat must carry a cost limit Quirky can enforce in its agent process, so it starts nothing without one.'
    }
  }
  return null
}

export async function chatAccessSupport(
  runtime: QuirkyRuntimeService,
  agent: string
): Promise<SessionAccessSupportResult> {
  const notIsolated = await chatAccessProblem(runtime, { agent, isReadOnly: false })
  const notReadOnly = await chatAccessProblem(runtime, { agent, isReadOnly: true })
  const problems = [...new Set([notIsolated, notReadOnly])].filter((problem) => problem !== null)
  return {
    isolated: notIsolated === null,
    readOnlyTools: notReadOnly === null ? [...CLAUDE_READ_ONLY_TOOLS] : null,
    filesOutsideWorkspace: 'not-denied',
    // The tool hooks hold file tools to the workspace, but that claim must cover every tool the
    // agent may use: shell containment is unproven above, and the cost limit ends chats between
    // replies, so neither is advertised as a hard guarantee a measured trial could rely on.
    workspaceWrites: 'not-confined',
    hardCostCap: false,
    reason: problems.join(' ') || CLAUDE_ISOLATION_UNPROVEN
  }
}
