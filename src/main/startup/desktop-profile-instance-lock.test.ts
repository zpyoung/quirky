import { describe, expect, it, vi } from 'vitest'
import type { QuirkydInstanceLock } from '../quirkyd/quirkyd-instance-lock'
import { QuirkydInstanceLockError } from '../quirkyd/quirkyd-data-root-privacy'
import { acquireDesktopProfileInstanceLock } from './desktop-profile-instance-lock'

describe('the desktop share of the profile instance lock', () => {
  it('takes the lock as the desktop', () => {
    const lock: QuirkydInstanceLock = Object.assign(Object.create(null), { release: vi.fn() })
    const acquire = vi.fn(() => lock)
    expect(acquireDesktopProfileInstanceLock('/profile', acquire)).toEqual({
      state: 'acquired',
      lock
    })
    expect(acquire).toHaveBeenCalledWith('/profile', { role: 'desktop' })
  })

  it.each(['quirkyd_instance_lock_held', 'quirkyd_instance_lock_holder_unverifiable'] as const)(
    'refuses while a quirkyd may serve the profile (%s), and says so',
    (code) => {
      const write = vi.fn()
      const result = acquireDesktopProfileInstanceLock(
        '/profile',
        () => {
          throw new QuirkydInstanceLockError(code, 'Another quirkyd (pid 7) ...')
        },
        write
      )
      expect(result).toEqual({
        state: 'held',
        message: 'Another quirkyd (pid 7) ...'
      })
      expect(write).toHaveBeenCalledWith(2, '[single-instance] Another quirkyd (pid 7) ...\n')
    }
  )

  it('still starts when the lock cannot be taken for any other reason', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      acquireDesktopProfileInstanceLock('/profile', () => {
        throw new QuirkydInstanceLockError('quirkyd_instance_lock_unreadable', 'unreadable')
      })
    ).toEqual({ state: 'unavailable' })
  })
})
