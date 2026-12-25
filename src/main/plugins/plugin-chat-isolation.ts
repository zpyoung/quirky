import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import type { SessionAccessSupportResult } from '../../shared/plugins/session-access'
import { admitClaudeIsolation } from '../claude/claude-isolation-admission'
import {
  agentIsolationProblem,
  CLAUDE_ISOLATION_UNPROVEN
} from '../native-chat/agent-isolation-support'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

/** Why a chat with this agent can't start without the person's own settings, or null when it can.
 *  Its launch asks again, and also checks the version of Claude. */
export async function chatIsolationProblem(
  runtime: QuirkyRuntimeService,
  agent: string,
  workspace?: string | null
): Promise<string | null> {
  const problem = agentIsolationProblem(agent)
  if (problem) {
    return problem
  }
  const home = await runtime.resolveStructuredAgentAccountHome('claude')
  if (!isLegacyAgentSessionAccountHome(home)) {
    throw new Error("Claude's settings folder is unknown.")
  }
  const admission = await admitClaudeIsolation({
    claudeConfigDir: home.path,
    ...(workspace ? { workspace } : {})
  })
  return admission.isAdmitted ? null : admission.reason
}

export async function chatAccessSupport(
  runtime: QuirkyRuntimeService,
  agent: string
): Promise<SessionAccessSupportResult> {
  const problem = await chatIsolationProblem(runtime, agent)
  return {
    isolated: problem === null,
    readOnlyTools: null,
    filesOutsideWorkspace: 'not-denied',
    reason: problem ?? CLAUDE_ISOLATION_UNPROVEN
  }
}
