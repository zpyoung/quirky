import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import { useSerializedStoredState } from './use-serialized-stored-state'

const mount = (load: () => Promise<string>, save: (value: string) => Promise<void>) =>
  mountHook(() => useSerializedStoredState('a', load, save), undefined)

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('useSerializedStoredState', () => {
  it('shows the stored value again when a save is refused', async () => {
    const hook = mount(
      async () => 'a',
      async () => {
        throw new Error('refused')
      }
    )
    await act(async () => {
      hook.current.setValue('b')
      hook.current.persist('b')
    })
    await act(async () => {
      await nextTask()
    })
    expect(hook.current.value).toBe('a')
  })

  it('leaves a later queued write in charge when an earlier save is refused', async () => {
    const load = vi.fn(async () => 'a')
    const later = deferredPromise<void>()
    const hook = mount(load, (value) =>
      value === 'b' ? Promise.reject(new Error('refused')) : later.promise
    )
    await act(async () => {
      hook.current.persist('b')
      hook.current.setValue('c')
      hook.current.persist('c')
      await nextTask()
    })
    expect(load).not.toHaveBeenCalled()
    await act(async () => {
      later.resolve()
      await nextTask()
    })
    expect(load).not.toHaveBeenCalled()
    expect(hook.current.value).toBe('c')
  })
})
