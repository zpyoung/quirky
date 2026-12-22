import { describe, expect, it } from 'vitest'
import { assertSafeRemotePathSegment, joinRemotePath } from './ssh-remote-platform'

describe('joinRemotePath', () => {
  it('joins POSIX remote paths', () => {
    expect(joinRemotePath('/home/me', '.quirky-remote')).toBe('/home/me/.quirky-remote')
  })
})

describe('assertSafeRemotePathSegment', () => {
  it('accepts ordinary names', () => {
    expect(() => assertSafeRemotePathSegment('report copy.txt')).not.toThrow()
  })

  it.each(['.', '..', '../secret', 'child/name', 'nul\0byte'])(
    'rejects invalid segment %j',
    (segment) => {
      expect(() => assertSafeRemotePathSegment(segment)).toThrow('Unsafe remote path segment')
    }
  )

  it('preserves valid POSIX names with backslashes and newlines', () => {
    expect(() => assertSafeRemotePathSegment('notes\\2026\nfinal.txt')).not.toThrow()
  })
})
