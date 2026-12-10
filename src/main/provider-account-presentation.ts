import type { ProviderAccountPresentationEdit } from '../shared/managed-account-types'

type SavedAccount = {
  id: string
  updatedAt: number
  displayName?: string
  displayOrder?: number
}

export function compareSavedAccounts(a: SavedAccount, b: SavedAccount): number {
  if (a.displayOrder !== undefined || b.displayOrder !== undefined) {
    return (a.displayOrder ?? Infinity) - (b.displayOrder ?? Infinity)
  }
  return b.updatedAt - a.updatedAt
}

export function applyAccountPresentationEdit<T extends SavedAccount>(
  accounts: readonly T[],
  edit: ProviderAccountPresentationEdit
): T[] | null {
  const sorted = [...accounts].sort(compareSavedAccounts)
  const index = sorted.findIndex((account) => account.id === edit.accountId)
  const account = sorted[index]
  if (!account) {
    throw new Error('That saved account no longer exists.')
  }
  if (edit.type === 'rename') {
    const displayName = edit.displayName.trim() || undefined
    if (displayName === account.displayName) {
      return null
    }
    return accounts.map((entry) => (entry.id === account.id ? { ...entry, displayName } : entry))
  }
  const adjacentIndex = index + (edit.direction === 'up' ? -1 : 1)
  const adjacent = sorted[adjacentIndex]
  if (!adjacent) {
    return null
  }
  sorted[index] = adjacent
  sorted[adjacentIndex] = account
  return sorted.map((entry, displayOrder) => ({ ...entry, displayOrder }))
}
