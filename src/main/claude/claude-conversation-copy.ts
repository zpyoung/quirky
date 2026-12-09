import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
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
      const forked = await forkClaudeTranscript({
        sourcePath,
        sourceSessionId: input.providerSessionId
      })
      if (!forked) {
        throw new Error('This Claude conversation has no messages to copy.')
      }
      return { sessionId: forked.sessionId, filePath: forked.filePath }
    }
  }
  throw new Error('No Claude home holds this conversation.')
}

/** The adapter's copy, read from any Claude home the chat's conversations may be in. */
export const claudeCopyConversation: NonNullable<
  StructuredAgentSessionAdapter['copyConversation']
> = ({ providerSessionId, accountHome }) =>
  copyClaudeConversation({ providerSessionId, claudeConfigDirs: claudeConfigDirsFor(accountHome) })

/** Removes the transcript a copy wrote. Only a file named for the copy's own session is removed, so
 *  a copy answered without its transcript, or with any other path, deletes nothing. */
export const claudeDeleteConversationCopy: NonNullable<
  StructuredAgentSessionAdapter['deleteConversationCopy']
> = async ({ copy }) => {
  if (!copy.filePath || basename(copy.filePath) !== `${copy.sessionId}.jsonl`) {
    return false
  }
  await rm(copy.filePath, { force: true })
  return true
}
