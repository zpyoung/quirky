import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credential } from './native-account-test-fixtures'
import {
  createAntigravityFileCredentialBackend,
  createAntigravityHostCredentialBackend,
  isAntigravityFileStorageHost
} from './native-credential-backend'

vi.mock('./native-macos-credentials', () => ({
  readAntigravityMacOSCredential: vi.fn(),
  writeAntigravityMacOSCredential: vi.fn()
}))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('execution-host native credential authority', () => {
  it('performs a real isolated file write/readback and detects a stale before-write credential', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'quirky-agy-backend-test-'))
    try {
      const path = join(dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
      const backend = createAntigravityFileCredentialBackend(path)
      await backend.write(credential('a'), null)
      expect((await backend.read())?.identity?.subject).toBe('a')
      await backend.write(credential('b'), credential('a'))
      expect(readFileSync(path, 'utf8')).toBe(credential('b'))
      await expect(backend.write(credential('a'), credential('a'))).rejects.toThrow(
        'changed during selection'
      )
      expect(readFileSync(path, 'utf8')).toBe(credential('b'))
      expect(statSync(path).mode & 0o077).toBe(0)
      chmodSync(path, 0o644)
      await expect(backend.read()).rejects.toThrow('read safely')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION'])(
    'uses the owning-host file bypass detector %s',
    (key) => {
      expect(isAntigravityFileStorageHost({ [key]: 'present' })).toBe(true)
      expect(isAntigravityFileStorageHost({ [key]: '' })).toBe(false)
    }
  )

  it('never guesses file mode from the platform alone', () => {
    expect(isAntigravityFileStorageHost({})).toBe(false)
  })

  it('capability-refuses unverified native linux without mutating client credentials', () => {
    for (const key of ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION']) {
      vi.stubEnv(key, '')
    }
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    expect(() => createAntigravityHostCredentialBackend('/task-home')).toThrow(
      'not supported on this host yet'
    )
  })
})
