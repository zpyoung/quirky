import type { AgentJournalPromptOption } from './agent-session-journal-types'

/** Use the provider adapter's intent, never a label or an opaque option id. */
export function isSingleUseApprovalOption(
  option: Pick<AgentJournalPromptOption, 'intent'>
): boolean {
  return option.intent === 'allow_once' || option.intent === 'reject_once'
}
