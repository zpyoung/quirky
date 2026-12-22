import { describe, expect, it, vi } from 'vitest'
import { getAntigravityAccountService } from './native-account-host'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'

vi.mock('./native-credential-backend', () => ({ createAntigravityHostCredentialBackend: vi.fn() }))

describe('Antigravity runtime authority guard', () => {
  it('rejects a distro accidentally attached to a host target', () => {
    expect(() => getAntigravityAccountService({ runtime: 'host' })).toThrow('not supported yet')
    expect(createAntigravityHostCredentialBackend).not.toHaveBeenCalled()
  })
})
