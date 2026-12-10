import { describe, expect, it } from 'vitest'
import { applyAccountPresentationEdit, compareSavedAccounts } from './provider-account-presentation'

describe('saved account presentation', () => {
  it('keeps the chosen order when an account signs in again', () => {
    const stored = [
      { id: 'older', displayName: 'Work', updatedAt: 1 },
      { id: 'newer', displayName: 'Personal', updatedAt: 2 }
    ]
    const moved = applyAccountPresentationEdit(stored, {
      type: 'move',
      accountId: 'older',
      direction: 'up'
    })
    expect(moved?.map((account) => account.id)).toEqual(['older', 'newer'])
    const withNewLogin = moved?.map((account) =>
      account.id === 'newer' ? { ...account, updatedAt: 3 } : account
    )
    expect(withNewLogin?.sort(compareSavedAccounts).map((account) => account.id)).toEqual([
      'older',
      'newer'
    ])
  })

  it('clears a custom name without changing the account revision or position', () => {
    const stored = [{ id: 'one', displayName: 'Work', updatedAt: 1, displayOrder: 0 }]
    expect(
      applyAccountPresentationEdit(stored, { type: 'rename', accountId: 'one', displayName: ' ' })
    ).toEqual([{ id: 'one', updatedAt: 1, displayOrder: 0, displayName: undefined }])
    expect(
      applyAccountPresentationEdit(stored, { type: 'move', accountId: 'one', direction: 'up' })
    ).toBeNull()
  })
})
