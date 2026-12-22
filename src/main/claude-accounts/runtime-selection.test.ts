import { describe, expect, it } from 'vitest'
import type { ClaudeManagedAccount } from '../../shared/managed-account-types'
import { pruneInvalidClaudeRuntimeSelection } from './runtime-selection'

function createAccount(
  overrides: Partial<ClaudeManagedAccount> & Pick<ClaudeManagedAccount, 'id'>
): ClaudeManagedAccount {
  const { id, ...rest } = overrides
  return {
    id,
    email: `${id}@example.com`,
    managedAuthPath: `/tmp/${id}`,
    managedAuthRuntime: 'host',
    authMethod: 'subscription-oauth',
    organizationUuid: null,
    organizationName: null,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    ...rest
  }
}

describe('Claude runtime account selection', () => {
  it('drops selections whose account belongs to another runtime', () => {
    const selection = pruneInvalidClaudeRuntimeSelection(
      {
        host: 'wsl-account',
        wsl: { Ubuntu: 'host-account', Debian: 'missing-account' }
      },
      [
        createAccount({ id: 'host-account' }),
        createAccount({
          id: 'wsl-account',
          managedAuthRuntime: 'wsl'
        })
      ]
    )

    expect(selection).toEqual({
      host: null,
      wsl: {}
    })
  })
})
