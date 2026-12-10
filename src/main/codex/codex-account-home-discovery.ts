import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { getQuirkyUserDataPath, getSystemCodexHomePath } from './codex-home-paths'
import { assertOwnedHostCodexManagedHomePath } from '../codex-accounts/host-codex-managed-home-ownership'

/** Checks on-disk account homes, including homes retained after account changes. */
export function getCodexAccountHomes(): string[] {
  const accountsRoot = join(getQuirkyUserDataPath(), 'codex-accounts')
  try {
    return readdirSync(accountsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        const accountHome = join(accountsRoot, entry.name, 'home')
        try {
          assertOwnedHostCodexManagedHomePath({
            candidatePath: accountHome,
            managedAccountsRoot: accountsRoot,
            systemCodexHomePath: getSystemCodexHomePath(),
            expectedAccountId: entry.name
          })
          return [accountHome]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

export function getCodexAccountHomeSessionDirectories(): string[] {
  return getCodexAccountHomes().flatMap((home) => {
    const sessions = join(home, 'sessions')
    try {
      // A redirected sessions root could make usage scan unrelated trees.
      return lstatSync(sessions).isDirectory() ? [sessions] : []
    } catch {
      return []
    }
  })
}
