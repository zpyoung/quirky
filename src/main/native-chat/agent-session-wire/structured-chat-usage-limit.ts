import { agentSessionAccountHomesEqual } from '../../../shared/agent-session-account-home'
import { agentSessionLaunchedAccount } from '../../../shared/agent-session-launched-account'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { refuse, type AgentSessionWireRefusal } from '../../../shared/agent-session-wire-refusals'
import { AgentSessionPreSpawnError } from './structured-agent-session-adapter'
import type { StructuredChatAccountSelection } from './structured-chat-account-selection'

/** A cut's reset applies to the account that hit it, not a validated replacement login. */
export async function manualChatUsageLimitRefusal(input: {
  record: AgentSessionRecord | null
  accounts: StructuredChatAccountSelection | undefined
  cutFence: number | undefined
  resetsAt: number | undefined
  now: number
}): Promise<AgentSessionWireRefusal | null> {
  const { record, accounts, cutFence, resetsAt, now } = input
  if (!record || !accounts || resetsAt === undefined || resetsAt <= now) {
    return null
  }
  const hit = agentSessionLaunchedAccount(record)
  // An older or unrelated owner's limit cannot be used to infer an account change.
  if (!hit || hit.fence !== cutFence) {
    return null
  }
  if (record.provider === 'antigravity' && hit.accountKey) {
    const target = await accounts.antigravity?.readSelected()
    if (target && target !== hit.accountKey) {
      return null
    }
  } else if (record.provider === 'claude' || record.provider === 'codex') {
    try {
      const target = accounts.resolve(record)
      if (target && !agentSessionAccountHomesEqual(target, hit.home)) {
        await accounts.validate(record, target)
        return null
      }
    } catch (error) {
      if (!(error instanceof AgentSessionPreSpawnError) || !error.reason) {
        throw error
      }
      return refuse(
        'agent_session_operation_invalid',
        { reason: error.reason },
        error.reason === 'notSignedIn'
          ? 'Sign in to the selected account on this host before continuing.'
          : 'The host account selection changed. Try again.'
      )
    }
  }
  return refuse(
    'agent_session_operation_invalid',
    { reason: 'usageLimitWaiting', resetsAt },
    'Wait for this account’s usage limit to reset, or select another account on this host.'
  )
}
