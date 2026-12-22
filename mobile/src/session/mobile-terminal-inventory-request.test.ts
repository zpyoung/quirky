import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { MobileTerminalInventoryRequest } from './mobile-terminal-inventory-request'

describe('MobileTerminalInventoryRequest', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shares an in-flight request and upgrades its empty-list handling', async () => {
    const response = deferredPromise<void>()
    const execute = vi.fn(async (allowsEmpty: () => boolean) => {
      await response.promise
      return allowsEmpty()
    })
    const requests = new MobileTerminalInventoryRequest()
    const startupStarted = vi.fn()
    const recoveryStarted = vi.fn()
    vi.spyOn(Date, 'now').mockReturnValueOnce(100).mockReturnValue(200)

    const startup = requests.run(false, execute, startupStarted)
    const recovery = requests.run(true, execute, recoveryStarted)
    expect(recovery).toBe(startup)
    expect(startupStarted).toHaveBeenCalledExactlyOnceWith(100)
    expect(recoveryStarted).toHaveBeenCalledExactlyOnceWith(100)
    await Promise.resolve()
    expect(execute).toHaveBeenCalledTimes(1)

    response.resolve()
    await expect(startup).resolves.toBe(true)
    await expect(recovery).resolves.toBe(true)
  })

  it('starts fresh after the shared request settles or rejects', async () => {
    const requests = new MobileTerminalInventoryRequest()
    const failure = new Error('transport lost')

    await expect(
      requests.run(true, async () => {
        throw failure
      })
    ).rejects.toBe(failure)
    await expect(requests.run(true, async () => true)).resolves.toBe(true)
  })

  it('fences a response after its route activation is replaced', async () => {
    const oldResponse = deferredPromise<void>()
    const nextResponse = deferredPromise<void>()
    const applied: string[] = []
    const runApplying = (
      requests: MobileTerminalInventoryRequest,
      response: Promise<void>,
      name: string
    ) =>
      requests.run(true, async (_allowsEmpty, isCurrent) => {
        await response
        if (!isCurrent()) {
          return false
        }
        applied.push(name)
        return true
      })
    const oldRequest = new MobileTerminalInventoryRequest()
    const deactivateOld = oldRequest.activate()
    const oldResult = runApplying(oldRequest, oldResponse.promise, 'old')
    await Promise.resolve()

    deactivateOld()
    const nextRequest = new MobileTerminalInventoryRequest()
    nextRequest.activate()
    const nextResult = runApplying(nextRequest, nextResponse.promise, 'next')
    await Promise.resolve()

    nextResponse.resolve()
    await expect(nextResult).resolves.toBe(true)
    oldResponse.resolve()
    await expect(oldResult).resolves.toBe(false)
    expect(applied).toEqual(['next'])
  })
})
