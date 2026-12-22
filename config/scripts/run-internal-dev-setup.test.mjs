import { describe, expect, it, vi } from 'vitest'
import { runInternalDevSetup } from './run-internal-dev-setup.mjs'

describe('runInternalDevSetup', () => {
  it('does nothing when QUIRKY_INTERNAL_DEV_SETUP is unset', () => {
    const spawn = vi.fn()

    expect(runInternalDevSetup({ env: {}, exists: vi.fn(), spawn })).toBe(0)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('does nothing when the configured setup path does not exist', () => {
    const spawn = vi.fn()

    expect(
      runInternalDevSetup({
        env: { QUIRKY_INTERNAL_DEV_SETUP: '/tmp/missing' },
        exists: () => false,
        spawn
      })
    ).toBe(0)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('skips non-executable setup paths on POSIX', () => {
    const spawn = vi.fn()

    expect(
      runInternalDevSetup({
        env: { QUIRKY_INTERNAL_DEV_SETUP: '/tmp/setup' },
        platform: 'linux',
        exists: () => true,
        access: () => {
          throw new Error('EACCES')
        },
        spawn
      })
    ).toBe(0)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('runs the optional setup with the worktree path and ignores its exit status', () => {
    const spawn = vi.fn(() => ({ status: 1 }))

    expect(
      runInternalDevSetup({
        env: {
          QUIRKY_INTERNAL_DEV_SETUP: '/tmp/setup',
          QUIRKY_WORKTREE_PATH: '/tmp/worktree'
        },
        platform: 'linux',
        exists: () => true,
        access: () => undefined,
        spawn
      })
    ).toBe(0)
    expect(spawn).toHaveBeenCalledWith('/tmp/setup', ['/tmp/worktree'], {
      stdio: 'inherit'
    })
  })
})
