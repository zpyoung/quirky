import { expect, it, vi } from 'vitest'
import { runMobilePausedOperation } from './mobile-paused-operation'

it('sends the confirmed Abort receipt even if the UI later reads a different run', async () => {
  const operation = { kind: 'rebase', runId: 'a'.repeat(64) } as const
  const send = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'git.pausedOperation') {
      return { kind: 'rebase', runId: 'b'.repeat(64) }
    }
    if (method === 'git.updatePausedOperation' && params?.operation === operation) {
      throw new Error('The Git operation changed.')
    }
    return undefined
  })

  await expect(
    runMobilePausedOperation(send, null, { action: 'abort', operation })
  ).rejects.toThrow('The Git operation changed.')
  expect(send.mock.calls.map(([method]) => method)).toEqual(['git.updatePausedOperation'])
})

it('does not try a legacy mutation when the receipt method is unavailable', async () => {
  const error = new Error('Unknown method')
  const send = vi.fn().mockRejectedValue(error)

  await expect(runMobilePausedOperation(send, null, { action: 'continue' })).rejects.toBe(error)
  expect(send).toHaveBeenCalledExactlyOnceWith('git.pausedOperation')
})
