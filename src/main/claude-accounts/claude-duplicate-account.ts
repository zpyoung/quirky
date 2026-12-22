import type { ClaudeManagedAccountSummary } from '../../shared/managed-account-types'

export type ClaudeAccountIdentityCandidate = {
  email: string | null
  organizationUuid: string | null
  managedAuthRuntime: 'host' | 'wsl'
}

function normalizeEmail(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase()
  return trimmed ? trimmed : null
}

function normalizeOrganizationUuid(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

// Why: the same Claude email can legitimately belong to two organizations, so a duplicate is only a
// match on email + organization, each side normalized (#6616).
export function findDuplicateClaudeAccount(
  accounts: readonly ClaudeManagedAccountSummary[],
  candidate: ClaudeAccountIdentityCandidate
): ClaudeManagedAccountSummary | null {
  const email = normalizeEmail(candidate.email)
  if (!email) {
    return null
  }
  const organizationUuid = normalizeOrganizationUuid(candidate.organizationUuid)
  return (
    accounts.find(
      (account) =>
        normalizeEmail(account.email) === email &&
        normalizeOrganizationUuid(account.organizationUuid) === organizationUuid
    ) ?? null
  )
}
