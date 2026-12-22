import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOGIN_PROCESS_CLOSE_FALLBACK_MS,
  LOGIN_PROCESS_POSIX_GRACE_MS,
  terminateInteractiveLoginProcess
} from './interactive-login-interruption'

function loginChild(pid = 4321): ChildProcess & EventEmitter {
  return Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    pid
  }) as unknown as ChildProcess & EventEmitter
}

afterEach(() => {
  vi.useRealTimers()
})

describe('terminateInteractiveLoginProcess', () => {
  it('forwards the interrupt signal to a direct POSIX child and awaits close', async () => {
    const child = loginChild()
    let terminated = false

    const pending = terminateInteractiveLoginProcess(child, 'SIGHUP').then(() => {
      terminated = true
    })

    expect(child.kill).toHaveBeenCalledWith('SIGHUP')
    await Promise.resolve()
    expect(terminated).toBe(false)

    child.emit('close', 1)
    await pending
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('force-kills an unresponsive POSIX child before the final bounded wait', async () => {
    vi.useFakeTimers()
    const child = loginChild()

    const pending = terminateInteractiveLoginProcess(child, 'SIGINT')
    await vi.advanceTimersByTimeAsync(LOGIN_PROCESS_POSIX_GRACE_MS)
    expect(child.kill).toHaveBeenNthCalledWith(1, 'SIGINT')
    expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL')

    await vi.advanceTimersByTimeAsync(LOGIN_PROCESS_CLOSE_FALLBACK_MS)
    await pending
  })
})
