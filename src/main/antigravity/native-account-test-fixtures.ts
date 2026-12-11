import { vi } from 'vitest'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from './native-account-service'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import { parseAntigravityNativeCredential } from './native-credential-codec'

export function credential(
  subject: string,
  generation = 1,
  email = `${subject}@example.invalid`,
  expiry: string | number = generation
) {
  const claims = {
    iss: 'https://accounts.google.com',
    sub: subject,
    email,
    email_verified: true,
    iat: generation
  }
  return JSON.stringify({
    auth_method: 'consumer',
    id_token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.synthetic`,
    token: {
      access_token: `synthetic-${generation}`,
      refresh_token: `refresh-${generation}`,
      expiry
    },
    future_field: { generation, preserved: true }
  })
}

export function harness(initial: string | null = credential('a'), now = Date.now) {
  let native = initial
  let vault: AntigravityAccountVault = { accounts: [], selectedAccountId: null }
  const store: AntigravityAccountStore = {
    read: vi.fn(() => structuredClone(vault)),
    write: vi.fn((next) => {
      vault = structuredClone(next)
    })
  }
  const backend: AntigravityCredentialBackend = {
    read: vi.fn(async () => (native ? parseAntigravityNativeCredential(native) : null)),
    write: vi.fn(async (contents, expected, beforeWrite) => {
      if (native !== expected) {
        throw new Error('native conflict')
      }
      const validate = await beforeWrite?.()
      validate?.()
      native = contents
    })
  }
  return {
    store,
    backend,
    service: new AntigravityAccountService(store, backend, now),
    setNative: (contents: string | null) => {
      native = contents
    },
    getNative: () => native,
    getVault: () => structuredClone(vault)
  }
}
