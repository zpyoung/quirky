import { chatLaunchRefusalText } from '@/lib/launch-chat-in-new-tab'
import { requestsCwdOutsideWorkspaceRoot } from '../../../../shared/terminal-startup-cwd'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { TuiAgent } from '../../../../shared/tui-agent'

export function chooseInitialContinuationAgent(args: {
  availableAgents: TuiAgent[]
  sourceAgent: TuiAgent | null
  defaultAgent: unknown
}): TuiAgent | null {
  if (args.sourceAgent && args.availableAgents.includes(args.sourceAgent)) {
    return args.sourceAgent
  }
  if (isTuiAgent(args.defaultAgent) && args.availableAgents.includes(args.defaultAgent)) {
    return args.defaultAgent
  }
  return args.availableAgents[0] ?? null
}

export function hasSpecificStartDirectory(
  startDirectory: string | null | undefined,
  workspacePath: string | null | undefined
): boolean {
  return requestsCwdOutsideWorkspaceRoot(workspacePath, startDirectory)
}

/** The existing unsupported-launch message for a chat that names a start directory. */
export function unsupportedChatStartDirectoryMessage(): string {
  return chatLaunchRefusalText('custom-start-directory')
}
