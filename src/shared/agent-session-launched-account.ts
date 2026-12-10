import {
  isAgentSessionAccountHome,
  isLegacyAgentSessionAccountHome,
  type LegacyAgentSessionAccountHome
} from './agent-session-account-home'
import type { AgentSessionRecord } from './agent-session-record'
import type { AgentSessionSegmentId } from './agent-session-segment'

/** Last account bound to a proved owner of this provider segment, not a client launch hint. */
export type AgentSessionLaunchedAccount = {
  provider: string
  segmentId?: AgentSessionSegmentId
  fence: number
  home: LegacyAgentSessionAccountHome
  accountKey?: string
}

export function agentSessionLaunchedAccount(
  record: Pick<AgentSessionRecord, 'provider' | 'liveSegmentId' | 'launchedAccount'>
): AgentSessionLaunchedAccount | undefined {
  const account = record.launchedAccount
  return account?.provider === record.provider &&
    account.segmentId === record.liveSegmentId &&
    Number.isSafeInteger(account.fence) &&
    account.fence >= 0 &&
    isAgentSessionAccountHome(account.home) &&
    isLegacyAgentSessionAccountHome(account.home) &&
    (account.accountKey === undefined || typeof account.accountKey === 'string')
    ? account
    : undefined
}

export function selectedChatAccountHome(
  record: AgentSessionRecord
): LegacyAgentSessionAccountHome | null {
  const home = agentSessionLaunchedAccount(record)?.home ?? record.accountHome
  return isLegacyAgentSessionAccountHome(home) ? home : null
}
