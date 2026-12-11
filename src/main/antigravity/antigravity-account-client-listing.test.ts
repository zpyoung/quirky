import { describe, expect, it, vi } from 'vitest'
import type { AntigravityAccountState } from '../../shared/antigravity-account-types'
import { listAntigravityAccountsForClient } from './antigravity-account-client-listing'

const saved: AntigravityAccountState = {
  accounts: [
    {
      id: 'saved-1',
      email: 'person@example.invalid',
      subject: 'provider-subject',
      authMethod: 'oauth',
      createdAt: 1,
      updatedAt: 2,
      displayName: 'Work',
      usage: {
        updatedAt: 3,
        buckets: [
          {
            name: 'Pro models',
            group: 'internal-group',
            windowName: 'Weekly',
            usedPercent: 40,
            windowMinutes: 10080,
            resetsAt: 9,
            resetDescription: 'Thu'
          }
        ]
      }
    }
  ],
  activeAccountId: null,
  nativeLoginUnverified: true,
  currentAccount: null,
  selectedAccountId: 'saved-1',
  terminalAccountSettings: true
}

function service() {
  return {
    listAccounts: vi.fn().mockResolvedValue({ ...saved, nativeLoginUnverified: undefined }),
    listSavedAccounts: vi.fn().mockResolvedValue(saved)
  }
}

describe('Antigravity account listing by client', () => {
  it('gives a phone only the saved name, email, selection and usage meters', async () => {
    const host = service()
    const result = await listAntigravityAccountsForClient(host, 'mobile')

    expect(host.listAccounts).not.toHaveBeenCalled()
    expect(result).toEqual({
      accounts: [
        {
          id: 'saved-1',
          email: 'person@example.invalid',
          displayName: 'Work',
          usage: {
            updatedAt: 3,
            buckets: [
              {
                name: 'Pro models',
                usedPercent: 40,
                windowMinutes: 10080,
                resetsAt: 9,
                resetDescription: 'Thu'
              }
            ]
          }
        }
      ],
      activeAccountId: null,
      selectedAccountId: 'saved-1'
    })
  })

  it('keeps the full verified list for a runtime client', async () => {
    const host = service()
    await listAntigravityAccountsForClient(host, 'runtime')

    expect(host.listAccounts).toHaveBeenCalledOnce()
    expect(host.listSavedAccounts).not.toHaveBeenCalled()
  })
})
