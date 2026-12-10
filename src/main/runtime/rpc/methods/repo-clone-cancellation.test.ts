import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'
import { REPO_CLONE_CANCELLATION_METHODS } from './repo-clone-cancellation'

const operationId = '65003ac4-21c6-4366-a438-4602aaeafc36'

const device = (pairedDeviceId: string) => ({ clientKind: 'mobile' as const, pairedDeviceId })

function setup(cloneRepo: QuirkyRuntimeService['cloneRepo']) {
  // SAFETY: the dispatcher uses the runtime ID, and the clone method is the only runtime call.
  const runtime = { getRuntimeId: () => 'runtime-1', cloneRepo } as unknown as QuirkyRuntimeService
  return new RpcDispatcher({ runtime, methods: REPO_CLONE_CANCELLATION_METHODS })
}

const clone = {
  id: 'clone',
  authToken: 'token',
  method: 'repo.cloneCancellable',
  params: { operationId, url: 'https://example.com/repo.git', destination: '/projects' }
}
const cancel = {
  id: 'cancel',
  authToken: 'token',
  method: 'repo.cloneCancel',
  params: { operationId }
}

describe('paired repository clone cancellation', () => {
  it('lets only the originating pairing cancel its clone and waits for cleanup', async () => {
    const started = Promise.withResolvers<AbortSignal>()
    const cleaned = Promise.withResolvers<void>()
    const runtimeClone: QuirkyRuntimeService['cloneRepo'] = vi.fn(
      async (_url, _path, _host, operation) => {
        if (!operation) {
          throw new Error('Missing clone cancellation')
        }
        started.resolve(operation.signal)
        await cleaned.promise
        operation.signal.throwIfAborted()
        throw new Error('The test clone was not cancelled')
      }
    )
    const dispatcher = setup(runtimeClone)
    const cloneReply = dispatcher.dispatch(clone, device('phone-a'))
    const signal = await started.promise
    await expect(dispatcher.dispatch(cancel, device('phone-b'))).resolves.toMatchObject({
      ok: true,
      result: { cancelled: false }
    })
    expect(signal.aborted).toBe(false)
    const aborted = Promise.withResolvers<void>()
    signal.addEventListener('abort', () => aborted.resolve(), { once: true })
    const cancelReply = dispatcher.dispatch(cancel, device('phone-a'))
    await aborted.promise
    cleaned.resolve()
    await expect(cancelReply).resolves.toMatchObject({ ok: true, result: { cancelled: true } })
    await expect(cloneReply).resolves.toMatchObject({ ok: true, result: { cancelled: true } })
  })

  it('does not abort a clone that already reached registration', async () => {
    const started = Promise.withResolvers<AbortSignal>()
    const finish = Promise.withResolvers<void>()
    const dispatcher = setup(async (_url, _path, _host, operation) => {
      if (!operation) {
        throw new Error('Missing clone cancellation')
      }
      operation.seal()
      started.resolve(operation.signal)
      await finish.promise
      return {
        id: 'repo',
        path: '/projects/repo',
        displayName: 'repo',
        badgeColor: 'blue',
        addedAt: 1,
        kind: 'git'
      }
    })
    const cloneReply = dispatcher.dispatch(clone, device('phone-a'))
    const signal = await started.promise
    await expect(dispatcher.dispatch(cancel, device('phone-a'))).resolves.toMatchObject({
      ok: true,
      result: { cancelled: false }
    })
    expect(signal.aborted).toBe(false)
    finish.resolve()
    await expect(cloneReply).resolves.toMatchObject({ ok: true, result: { repo: { id: 'repo' } } })
  })
})
