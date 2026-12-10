import { stat } from 'node:fs/promises'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session-account-home'
import { getManagedDataAccountService } from '../managed-data-accounts/service'

type OpenCodeAccountReader = {
  list: (provider: 'opencode') => { accounts: readonly { id: string }[] }
}

/** Whether a segment's own account still exists on this host: its directory, or its managed OpenCode
 *  profile; the user's own OpenCode environment is always there. */
export async function switchAccountHomeResolves(
  accountHome: AgentSessionAccountHome,
  managedAccounts: () => OpenCodeAccountReader = getManagedDataAccountService
): Promise<boolean> {
  if (isLegacyAgentSessionAccountHome(accountHome)) {
    return stat(accountHome.path).then(
      () => true,
      () => false
    )
  }
  if (accountHome.locator.kind === 'unmanaged') {
    return true
  }
  const profileId = accountHome.locator.managedProfileId.toLowerCase()
  try {
    return managedAccounts()
      .list('opencode')
      .accounts.some((account) => account.id.toLowerCase() === profileId)
  } catch {
    return false
  }
}
