import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import type { SessionAccessSupportResult } from '../../shared/plugins/session-access'
import { CLAUDE_READ_ONLY_TOOLS } from '../claude/claude-isolated-tool-access'
import { admitClaudeIsolation } from '../claude/claude-isolation-admission'
import { workspaceGitUnsafe } from '../claude/claude-isolated-sandbox'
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
 * Why an explicitly restricted plugin chat cannot start here, or null when it can. Only a chat
 * that asked for `access: 'restricted'` is judged here; every other isolated or read-only chat
 * keeps its own admission. Refused before dispatch, fail-closed: a
 * remote host, any workspace the host did not create as this plugin's disposable folder, a
 * folder that cannot be resolved or whose Git data cannot be proven inside it, or no cost
 * limit for the agent process to be metered by.
 */
export async function restrictedChatProblem(input: {
  hostId?: string
  workspaceKind: string
  costMicros?: number
  workspacePath: string | null | undefined
}): Promise<RestrictedProblem | null> {
  if (input.hostId !== undefined && input.hostId !== 'local') {
    return { code: 'peer_offline', reason: 'A restricted chat only starts on this Mac.' }
  }
  if (input.workspaceKind !== 'plugin-folder') {
    return {
      code: 'access_unsupported',
      reason:
        'A restricted chat starts only in a disposable folder the host created for this plugin, not in a worktree, folder or repository.'
    }
  }
  if (!input.workspacePath) {
    return {
      code: 'access_unsupported',
      reason: 'A restricted chat starts only in a disposable folder the host could resolve.'
    }
  }
  if (await workspaceGitUnsafe(input.workspacePath)) {
    return {
      code: 'access_unsupported',
      reason: 'A restricted chat starts only where Git data is proven inside its disposable folder.'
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
