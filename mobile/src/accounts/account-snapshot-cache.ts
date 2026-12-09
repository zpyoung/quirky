import { readScreenSnapshot, saveScreenSnapshot } from '../cache/screen-snapshot'
import { decodeAccountsSnapshot, type AccountsSnapshot } from '../components/accounts-snapshot'

const SNAPSHOT_KEY = 'accounts-v1'

export function saveAccountsSnapshot(hostId: string, snapshot: AccountsSnapshot): void {
  if (hostId) {
    saveScreenSnapshot(hostId, SNAPSHOT_KEY, snapshot)
  }
}

export async function readAccountsSnapshot(hostId: string) {
  const stored = await readScreenSnapshot(hostId, SNAPSHOT_KEY)
  if (stored) {
    try {
      return { data: decodeAccountsSnapshot(stored.data), at: stored.savedAt }
    } catch {
      return null
    }
  }
  return null
}
EOF