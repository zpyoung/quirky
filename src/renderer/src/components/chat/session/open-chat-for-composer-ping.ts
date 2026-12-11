import { translate } from '@/i18n/i18n'
import { releaseStructuredDraftLaunch } from '@/lib/structured-agent-session-draft-launch'
import { supportsStructuredAgentSessionCreateMessage } from '@/runtime/structured-agent-session-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

function originNotReady(): string {
  return translate(
    'components.chat.composer.mentionOriginNotReady',
    "This chat isn't ready to send a ping. Try again after it opens."
  )
}

export async function openChatForComposerPing(args: {
  sessionId: string
  target: RuntimeClientTarget
  worktreeId: string | undefined
  draft: boolean
}): Promise<string | null> {
  const { sessionId, target, worktreeId, draft } = args
  if (!draft || worktreeId === undefined) {
    return originNotReady()
  }
  if (!(await supportsStructuredAgentSessionCreateMessage(target))) {
    return translate(
      'components.chat.composer.mentionOriginUnsupported',
      "This host can't open a chat from a ping. Send a chat message first or update the host."
    )
  }
  try {
    const receipt = await releaseStructuredDraftLaunch(worktreeId, sessionId, {
      requireAtRest: true
    })
    return receipt?.sessionId === sessionId ? null : originNotReady()
  } catch {
    return originNotReady()
  }
}
