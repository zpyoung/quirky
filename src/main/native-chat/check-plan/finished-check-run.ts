// What a finished shell call says about the check it ran.

import type { CheckStatus } from '../../../packages/plugin-sdk/check-results'
import { agentJournalToolCallLifecycle } from '../../../shared/agent-journal-tool-call-lifecycle'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session-journal-types'
import type { PolicyCheck } from './check-policy'

function exitCodeOf(call: AgentJournalToolCallItem): number | undefined {
  // Some agents only print the code: one at the head of a failed command's output, one after it.
  const printed = /^(?:Error: )?Exit code (\d{1,3})\b|\nCommand exited with code (\d{1,3})$/.exec(
    call.output?.head ?? ''
  )
  const code = printed?.[1] ?? printed?.[2]
  return call.exitCode ?? (code === undefined ? undefined : Number(code))
}

export function endOf(
  call: AgentJournalToolCallItem,
  { busyExit }: Pick<PolicyCheck, 'busyExit'>
): { status: CheckStatus; reason: string | null } {
  const exit = exitCodeOf(call)
  if (agentJournalToolCallLifecycle(call) === 'interrupted') {
    return { status: 'canceled', reason: null }
  }
  if (call.endedAs !== undefined) {
    return { status: 'unavailable', reason: 'ending_unknown' }
  }
  if (busyExit !== undefined && exit === busyExit) {
    return { status: 'unavailable', reason: 'lock_busy' }
  }
  return call.state === 'completed' && (exit === undefined || exit === 0)
    ? { status: 'passed', reason: null }
    : { status: 'failed', reason: null }
}
