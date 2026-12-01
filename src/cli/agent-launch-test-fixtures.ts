import { AGENT_LAUNCH_RUNTIME_CAPABILITIES } from '../shared/agent-launch-runtime-capability'
import { AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY } from '../shared/agent-session-runtime-capabilities'
import { okFixture } from './test-fixtures'

/** A host that runs `agent.launch`, as `status.get` reports it. */
export function agentLaunchHostFixture() {
  return okFixture('req_status', { capabilities: [...AGENT_LAUNCH_RUNTIME_CAPABILITIES] })
}

/** A host that also reads `agent: 'chat'`, as `status.get` reports it. */
export function agentLaunchChatHostFixture() {
  return okFixture('req_status', {
    capabilities: [
      ...AGENT_LAUNCH_RUNTIME_CAPABILITIES,
      AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY
    ]
  })
}

/** What `agent.launch` answers for a launch that asked for neither a chat nor a surface. */
export function agentLaunchFixture(worktreeId: string, warning?: string) {
  return okFixture('req_launch', {
    outcome: { kind: 'terminal', handle: 'term_1' },
    worktreeId,
    receipt: {
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'user_default',
      detail: 'Started Codex in a terminal.'
    },
    prompt: { delivery: 'submit', outcome: 'handed-to-terminal' },
    ...(warning ? { warning } : {})
  })
}

/** What `agent.launch` answers when the caller asked for a chat on Codex. */
export function agentLaunchChatFixture(worktreeId: string) {
  return okFixture('req_launch', {
    outcome: { kind: 'structured', sessionId: 'codex_1', handle: 'agent_1' },
    worktreeId,
    receipt: {
      mode: 'structured',
      preferred: 'structured',
      reason: 'requested',
      detail: 'Started a structured chat session, as requested.'
    },
    prompt: { delivery: 'submit', outcome: 'journaled', messageId: 'msg_1' }
  })
}
