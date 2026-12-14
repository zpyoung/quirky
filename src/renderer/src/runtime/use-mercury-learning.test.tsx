// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { MercuryProfileTarget } from '../../../shared/mercury-profiles'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { useMercuryLearning, type MercuryLearning } from './use-mercury-learning'

const mock = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('./runtime-rpc-client', () => ({ callRuntimeRpc: mock.call }))
vi.mock('./use-mercury-profiles', () => ({ useHostCapability: () => true }))

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const AVATAR: MercuryProfileTarget = { role: 'avatar' }

it("reads the profile's learning again when its key or consent makes the owner answerable", async () => {
  mock.call.mockReset()
  mock.call
    .mockResolvedValueOnce({ profileKey: 'avatar', answer: 'owner-unavailable' })
    .mockResolvedValueOnce({ profileKey: 'avatar', answer: 'ready' })
  const { result, rerender } = renderHook(
    ({ eligibility }: { eligibility: string }) =>
      useMercuryLearning(LOCAL, AVATAR, true, eligibility),
    { initialProps: { eligibility: 'no-key' } }
  )
  await waitFor(() => expect(result.current.status).toMatchObject({ answer: 'owner-unavailable' }))

  // the same profile, now with a key and consent: no remount, no timer, one more read
  rerender({ eligibility: 'ready' })

  await waitFor(() => expect(result.current.status).toMatchObject({ answer: 'ready' }))
  expect(mock.call).toHaveBeenCalledTimes(2)
  expect(mock.call).toHaveBeenLastCalledWith(LOCAL, 'mercuryLearning.status', { target: AVATAR })
})

it('never shows an answer older than the latest read', async () => {
  mock.call.mockReset()
  const older = Promise.withResolvers<object>()
  mock.call
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce({ profileKey: 'avatar', answer: 'newer' })
  const { result, rerender } = renderHook(
    ({ eligibility }: { eligibility: string }) =>
      useMercuryLearning(LOCAL, AVATAR, true, eligibility),
    { initialProps: { eligibility: 'first' } }
  )
  rerender({ eligibility: 'second' })
  await waitFor(() => expect(result.current.status).toMatchObject({ answer: 'newer' }))

  older.resolve({ profileKey: 'avatar', answer: 'older' })
  await older.promise
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(result.current.status).toMatchObject({ answer: 'newer' })
})

it('shows only the profile you switched to when a change made on the last one settles after it', async () => {
  mock.call.mockReset()
  const change = Promise.withResolvers<object>()
  mock.call.mockImplementation((_host: unknown, method: string, params: { target?: unknown }) => {
    if (method !== 'mercuryLearning.status') {
      return change.promise
    }
    const bot = JSON.stringify(params.target) === JSON.stringify({ role: 'bot', botId: 'b' })
    return Promise.resolve({ profileKey: bot ? 'bot-b' : 'avatar', answer: bot ? 'B' : 'A' })
  })
  const { result, rerender } = renderHook<MercuryLearning, { target: MercuryProfileTarget }>(
    ({ target }) => useMercuryLearning(LOCAL, target, true, 'ready', 0),
    { initialProps: { target: AVATAR } }
  )
  await waitFor(() => expect(result.current.status).toMatchObject({ answer: 'A' }))

  // a change on A is still pending when you switch to B
  const pending = result.current.call('mercuryLearning.setOptIn', { target: AVATAR })
  rerender({ target: { role: 'bot', botId: 'b' } })
  expect(result.current.status).toBeNull()
  await waitFor(() => expect(result.current.status).toMatchObject({ answer: 'B' }))
  const reads = () =>
    mock.call.mock.calls.filter(([, method]) => method === 'mercuryLearning.status').length
  const readsBefore = reads()

  // A's change settles: it starts no read for A and nothing of A's reaches B
  change.resolve({ ok: true })
  await pending
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(reads()).toBe(readsBefore)
  expect(result.current.status).toMatchObject({ answer: 'B' })
})

it('keeps the newest read of a profile you come back to, whatever an older read of it says', async () => {
  mock.call.mockReset()
  const firstA = Promise.withResolvers<object>()
  let avatarReads = 0
  mock.call.mockImplementation((_host: unknown, _method: string, params: { target?: unknown }) => {
    if (JSON.stringify(params.target) === JSON.stringify({ role: 'bot', botId: 'b' })) {
      return Promise.resolve({ profileKey: 'bot-b', answer: 'B' })
    }
    avatarReads += 1
    return avatarReads === 1
      ? firstA.promise
      : Promise.resolve({ profileKey: 'avatar', answer: 'A again' })
  })
  const { result, rerender } = renderHook<MercuryLearning, { target: MercuryProfileTarget }>(
    ({ target }) => useMercuryLearning(LOCAL, target, true, 'ready', 0),
    { initialProps: { target: AVATAR } }
  )
  // A's first read is still out when you go to B and back to A
  rerender({ target: { role: 'bot', botId: 'b' } })
  await waitFor(() => expect(result.current.status).toMatchObject({ answer: 'B' }))
  rerender({ target: AVATAR })
  await waitFor(() => expect(result.current.status).toMatchObject({ answer: 'A again' }))

  // the old A read answers last, numbered like the new A's first read, and is still not shown
  firstA.resolve({ profileKey: 'avatar', answer: 'A before' })
  await firstA.promise
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(result.current.status).toMatchObject({ answer: 'A again' })
})
