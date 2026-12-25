import { join } from 'node:path'
import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { selectedChatAccountHome } from '../../shared/agent-session-launched-account'
import { activeProviderContext } from '../../shared/agent-session-provider-context'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import { claudeTranscriptExists } from '../claude/claude-structured-launch-home'
import { getClaudeProfileRouter } from '../claude-accounts/claude-profile-installed-router'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

/**
 * Why starting this chat's agent again might not bring its conversation back, or null when it is
 * saved where the agent looks for it. An agent that can't find it may begin a new one unasked.
 */
export async function savedConversationProblem(
  runtime: Pick<QuirkyRuntimeService, 'resolveStructuredAgentAccountHome'>,
  record: AgentSessionRecord
): Promise<string | null> {
  const providerSessionId = activeProviderContext(record).head?.handle.nativeId
  if (!providerSessionId) {
    return 'The agent of this chat never saved a conversation.'
  }
  const { provider } = record
  const name = isTuiAgent(provider) ? TUI_AGENT_DISPLAY_NAMES[provider] : provider
  let isSaved: boolean
  if (provider === 'claude') {
    // With accounts, a start follows the one selected now, not the one the chat began with.
    const home = getClaudeProfileRouter()
      ? await runtime.resolveStructuredAgentAccountHome('claude')
      : record.accountHome
    isSaved = await claudeTranscriptExists({
      providerSessionId,
      claudeConfigDir: requireLegacyAgentSessionAccountHome(home).path
    })
  } else if (provider === 'codex') {
    const home =
      selectedChatAccountHome(record) ?? requireLegacyAgentSessionAccountHome(record.accountHome)
    isSaved =
      (await resolveSessionFilePath('codex', providerSessionId, {
        codexSessionsDirs: [join(home.path, 'sessions')]
      })) !== null
  } else {
    return `Quirky can't check that ${name} still has the conversation of this chat, so it doesn't start it again.`
  }
  return isSaved
    ? null
    : `The conversation of this chat isn't saved where ${name} would look for it now.`
}
