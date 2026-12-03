import { join } from 'node:path'
import type { AiVaultConversationCopy } from '../../shared/ai-vault-resume-preparation'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { claudeConfigDirsFor } from './claude-rewind-fork'
import { forkClaudeTranscript } from './claude-rewind-transcript'

/**
 * Copies Claude conversation `providerSessionId`, whole, into a new session saved beside it in the
 * first of `claudeConfigDirs` that holds it. Reads only the saved transcript, so the chat's Claude
 * child need not be running, and leaves the original untouched.
 */
export async function copyClaudeConversation(input: {
  providerSessionId: string
  claudeConfigDirs: readonly string[]
}): Promise<AiVaultConversationCopy> {
  for (const claudeConfigDir of new Set(input.claudeConfigDirs)) {
    const sourcePath = await resolveSessionFilePath('claude', input.providerSessionId, {
      claudeProjectsDir: join(claudeConfigDir, 'projects')
    })
    if (sourcePath) {
      const { sessionId, filePath } = await forkClaudeTranscript({
        sourcePath,
        sourceSessionId: input.providerSessionId
      })
      return { sessionId, filePath }
    }
  }
  throw new Error('No Claude home holds this conversation.')
}

/** The adapter's copy, read from any Claude home the chat's conversations may be in. */
export const claudeCopyConversation: NonNullable<
  StructuredAgentSessionAdapter['copyConversation']
> = ({ providerSessionId, accountHome }) =>
  copyClaudeConversation({ providerSessionId, claudeConfigDirs: claudeConfigDirsFor(accountHome) })
