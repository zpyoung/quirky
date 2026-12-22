import { describe, expect, it, vi } from 'vitest'
import { getAntigravityAccountService } from './native-account-host'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'

vi.mock('./native-credential-backend', () => ({ createAntigravityHostCredentialBackend: vi.fn() }))

describe('Antigravity runtime authority guard', () => {
  it('refuses a WSL target from an older client before resolving a host backend', () => {
    expect(() => getAntigravityAccountService({ runtime: 'wsl' })).toThrow(
      'host account was not changed'
    )
    expect(createAntigravityHostCredentialBackend).not.toHaveBeenCalled()
  })
})
