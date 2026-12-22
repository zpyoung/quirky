import { describe, expect, it } from 'vitest'
import type { CodexManagedAccount } from '../../shared/managed-account-types'
import {
  normalizeCodexRuntimeSelection,
  pruneInvalidCodexRuntimeSelection,
  setSelectedCodexAccountIdForTarget
} from './runtime-selection'

function createAccount(
  overrides: Partial<CodexManagedAccount> & Pick<CodexManagedAccount, 'id'>
): CodexManagedAccount {
  const { id, ...rest } = overrides
  return {
    id,
    email: `${id}@example.com`,
    managedHomePath: `/tmp/${id}`,
    managedHomeRuntime: 'host',
    providerAccountId: null,
    workspaceLabel: null,
    workspaceAccountId: null,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    ...rest
  }
}

describe('Codex runtime account selection', () => {
  it('ignores per-distro selections that an older profile saved', () => {
    expect(
      normalizeCodexRuntimeSelection({
        activeCodexManagedAccountIdsByRuntime: {
          host: 'host-account',
          wsl: { Ubuntu: 'wsl-account' }
        }
      })
    ).toEqual({ host: 'host-account', wsl: {} })
  })

  it('sets and clears the selected account', () => {
    const selected = setSelectedCodexAccountIdForTarget({ host: null, wsl: {} }, 'host-account')

    expect(selected).toEqual({ host: 'host-account', wsl: {} })
    expect(setSelectedCodexAccountIdForTarget(selected, null)).toEqual({ host: null, wsl: {} })
  })

  it('drops a selection that names no account', () => {
    const accounts = [createAccount({ id: 'host-account' })]

    expect(pruneInvalidCodexRuntimeSelection({ host: 'missing', wsl: {} }, accounts)).toEqual({
      host: null,
      wsl: {}
    })
    expect(pruneInvalidCodexRuntimeSelection({ host: 'host-account', wsl: {} }, accounts)).toEqual({
      host: 'host-account',
      wsl: {}
    })
  })
})
