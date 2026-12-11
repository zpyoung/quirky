import type { BrowserHistoryEntry } from '../../../shared/browser-workspace-types'
import { browserHistoryEntriesSchema } from '../../../shared/workspace-session-browser-schema'
import { normalizeBrowserHistoryEntries } from '../../../shared/workspace-session-browser-history'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import type { ProtectedSecretPersistence } from '../../protected-secret-persistence'

const SLOT = 'workspaceSession.importedBrowserHistory'

type StoredWorkspaceSession = WorkspaceSessionState & { importedBrowserHistory?: string }

export function protectWorkspaceSessionHistory(
  session: WorkspaceSessionState,
  encrypt: (slot: string, plaintext: string, requireStrongProtection: boolean) => string
): StoredWorkspaceSession {
  const all = session.browserUrlHistory
  if (!all?.some((entry) => entry.imported)) {
    const sealed = encrypt(SLOT, '', true)
    return sealed ? { ...session, importedBrowserHistory: sealed } : session
  }
  const browserUrlHistory: BrowserHistoryEntry[] = []
  const imported: BrowserHistoryEntry[] = []
  for (const entry of all) {
    if (entry.imported) {
      imported.push(entry)
    } else {
      browserUrlHistory.push(entry)
    }
  }
  return {
    ...session,
    browserUrlHistory,
    importedBrowserHistory: encrypt(SLOT, JSON.stringify(imported), true) || undefined
  }
}

export function restoreWorkspaceSessionHistory(
  session: StoredWorkspaceSession | undefined,
  secrets: ProtectedSecretPersistence
): WorkspaceSessionState | undefined {
  if (typeof session?.importedBrowserHistory !== 'string') {
    return session
  }
  const { importedBrowserHistory: sealed, ...rest } = session
  const unsealed = secrets.decryptWithStatus(SLOT, sealed, undefined, true)
  if (unsealed.status !== 'decrypted' || !unsealed.plaintext) {
    return rest
  }
  try {
    const rows = browserHistoryEntriesSchema.safeParse(JSON.parse(unsealed.plaintext))
    if (rows.success) {
      const browserUrlHistory = normalizeBrowserHistoryEntries([
        ...rows.data.map((row): BrowserHistoryEntry => ({ ...row, imported: true })),
        ...(rest.browserUrlHistory ?? [])
      ])
      return { ...rest, browserUrlHistory }
    }
  } catch {
    // An invalid encrypted payload must not affect ordinary history.
  }
  return rest
}
