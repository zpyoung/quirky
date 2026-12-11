import { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { ArmForegroundExitWatch } from '../../shared/pty-foreground-exit-watch'
import { DaemonForegroundExitWatches } from './daemon-foreground-exit-watches'

const terminal = { id: 'pty', incarnationId: 'first', watchId: 'watch-a' }

it('withholds a late exit on a replaced connection without settling its successor', async () => {
  const socket = new Socket()
  const successorSocket = new Socket()
  const watches = new DaemonForegroundExitWatches()
  const pending = Promise.withResolvers<boolean>()
  const arm = async () => ({ result: pending.promise })
  let current = true
  const isCurrent = () => current
  await expect(
    watches.route(socket, { ...terminal, action: 'arm', processName: 'codex' }, isCurrent, arm)
  ).resolves.toBe('armed')
  const result = watches.route(socket, { ...terminal, action: 'wait' }, isCurrent, arm)
  const successor = Promise.withResolvers<boolean>()
  const armSuccessor = async () => ({ result: successor.promise })
  const isSuccessorCurrent = () => true
  current = false
  await expect(
    watches.route(
      successorSocket,
      { ...terminal, action: 'arm', processName: 'codex' },
      isSuccessorCurrent,
      armSuccessor
    )
  ).resolves.toBe('armed')
  const successorResult = watches.route(
    successorSocket,
    { ...terminal, action: 'wait' },
    isSuccessorCurrent,
    armSuccessor
  )
  pending.resolve(true)
  await expect(result).resolves.toBe('retry')
  successor.resolve(true)
  await expect(successorResult).resolves.toBe('exited')
  successorSocket.destroy()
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
  await watches.route(socket, { ...terminal, id: 'other-pty', action: 'cancel' }, isCurrent, arm)
  await watches.route(
    socket,
    { ...terminal, incarnationId: 'replacement', action: 'cancel' },
    isCurrent,
    arm
  )
  await expect(
    watches.route(
      socket,
      { ...terminal, incarnationId: 'replacement', action: 'wait' },
      isCurrent,
      arm
    )
  ).resolves.toBeNull()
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

it('expires a registered watch without an exit notification and allows a new watch', async () => {
  vi.useFakeTimers()
  const socket = new Socket()
  try {
    const watches = new DaemonForegroundExitWatches()
    const arm = vi.fn<ArmForegroundExitWatch>(async (_agent, signal) => {
      const pending = Promise.withResolvers<boolean>()
      signal.addEventListener('abort', () => pending.resolve(false), { once: true })
      return { result: pending.promise }
    })
    const isCurrent = () => true
    await expect(
      watches.route(socket, { ...terminal, action: 'arm', processName: 'codex' }, isCurrent, arm)
    ).resolves.toBe('armed')
    const waiting = watches.route(socket, { ...terminal, action: 'wait' }, isCurrent, arm)
    const signal = arm.mock.calls[0]?.[1]
    await vi.advanceTimersByTimeAsync(24_999)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(waiting).resolves.toBe('retry')

    const retry = { ...terminal, watchId: 'watch-b' }
    await expect(
      watches.route(socket, { ...retry, action: 'arm', processName: 'codex' }, isCurrent, arm)
    ).resolves.toBe('armed')
    await watches.route(socket, { ...retry, action: 'cancel' }, isCurrent, arm)
  } finally {
    socket.destroy()
    vi.useRealTimers()
  }
})
