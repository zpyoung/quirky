import { describe, expect, it } from 'vitest'
import { resolvePtyOwnerBackend } from './pty-owner-backend'

describe('resolvePtyOwnerBackend', () => {
  it('names the POSIX PTY as the owner', () => {
    expect(resolvePtyOwnerBackend()).toBe('posix-pty')
  })
})
