import type {
  AntigravityAccountState,
  AntigravitySavedUsage
} from '../../shared/antigravity-account-types'

/** What a phone may read of the owning host's saved Antigravity accounts. */
export type AntigravityPhoneAccountState = {
  accounts: {
    id: string
    email: string | null
    displayName?: string
    usage?: AntigravitySavedUsage
  }[]
  activeAccountId: string | null
  selectedAccountId: string | null
}

type AntigravityAccountListing = {
  listAccounts(): Promise<AntigravityAccountState>
  listSavedAccounts(): Promise<AntigravityAccountState>
}

/**
 * The account list a client receives. A phone gets saved slots without opening the native login,
 * limited to the fields its Accounts screen shows: no provider subject, sign-in method, timestamps
 * or credential-bearing entries. Other clients keep the full list.
 */
export async function listAntigravityAccountsForClient(
  service: AntigravityAccountListing,
  clientKind: string | undefined
): Promise<AntigravityAccountState | AntigravityPhoneAccountState> {
  if (clientKind !== 'mobile') {
    return service.listAccounts()
  }
  const state = await service.listSavedAccounts()
  return {
    accounts: state.accounts.map((account) => ({
      id: account.id,
      email: account.email,
      ...(account.displayName !== undefined ? { displayName: account.displayName } : {}),
      ...(account.usage
        ? {
            usage: {
              updatedAt: account.usage.updatedAt,
              buckets: account.usage.buckets.map((bucket) => ({
                name: bucket.name,
                usedPercent: bucket.usedPercent,
                windowMinutes: bucket.windowMinutes,
                resetsAt: bucket.resetsAt,
                resetDescription: bucket.resetDescription
              }))
            }
          }
        : {})
    })),
    activeAccountId: state.activeAccountId,
    selectedAccountId: state.selectedAccountId
  }
}
