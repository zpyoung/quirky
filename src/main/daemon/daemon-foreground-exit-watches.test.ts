import { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { ArmForegroundExitWatch } from '../../shared/pty-foreground-exit-watch'
import { DaemonForegroundExitWatches } from './daemon-foreground-exit-watches'

const terminal = { id: 'pty', incarnationId: 'first', watchId: 'watch-a' }

it('withholds a late positive exit once the session no longer belongs to the request', async () => {
  const socket = new Socket()
  const watches = new DaemonForegroundExitWatches()
  const pending = Promise.withResolvers<boolean>()
  const arm = async () => ({ result: pending.promise })
  let current = true
  const isCurrent = () => current
  await expect(
    watches.route(socket, { ...terminal, action: 'arm', processName: 'codex' }, isCurrent, arm)
  ).resolves.toBe('armed')
  const result = watches.route(socket, { ...terminal, action: 'wait' }, isCurrent, arm)
  current = false
  pending.resolve(true)
  await expect(result).resolves.toBe('retry')
  socket.destroy()
})

it('fences cancellation and wait settlement to the original socket and watch', async () => {
  const socket = new Socket()
  const replacement = new Socket()
  const watches = new DaemonForegroundExitWatches()
  const pending = Promise.withResolvers<boolean>()
  const arm = vi.fn<ArmForegroundExitWatch>(async (_agent, signal) => {
    signal.addEventListener('abort', () => pending.resolve(false), { once: true })
    return { result: pending.promise }
  })
  const isCurrent = () => true
  await expect(
    watches.route(socket, { ...terminal, action: 'arm', processName: 'codex' }, isCurrent, arm)
  ).resolves.toBe('armed')
  const signal = arm.mock.calls[0]?.[1]
  await watches.route(replacement, { ...terminal, action: 'cancel' }, isCurrent, arm)
  await watches.route(
    socket,
    { ...terminal, watchId: 'watch-old', action: 'cancel' },
    isCurrent,
    arm
  )
  expect(signal?.aborted).toBe(false)
  const waiting = watches.route(socket, { ...terminal, action: 'wait' }, isCurrent, arm)
  socket.destroy()
  await expect(waiting).resolves.toBe('retry')
  expect(signal?.aborted).toBe(true)
  replacement.destroy()
})
