import { describe, expect, it, vi } from 'vitest'
import { createAuthFilesystemOperation } from './auth-filesystem-operation'

describe('createAuthFilesystemOperation', () => {
  it('does not start an operation for an already-aborted waiter', async () => {
    const raw = vi.fn(async () => 'unexpected')
    const operation = createAuthFilesystemOperation(raw)
    const controller = new AbortController()
    const abortError = new Error('already expired')
    controller.abort(abortError)

    await expect(operation.wait(controller.signal)).rejects.toBe(abortError)
    await expect(operation.result).rejects.toBe(abortError)
    expect(raw).not.toHaveBeenCalled()
  })
})
