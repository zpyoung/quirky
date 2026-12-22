import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadDefaultSessionView,
  saveDefaultSessionView,
  type MobileSessionView
} from '../storage/session-view-preferences'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { useMobileDefaultSessionViewPreference } from './use-mobile-default-session-view-preference'

vi.mock('../storage/session-view-preferences', () => ({
  DEFAULT_SESSION_VIEW: 'terminal',
  loadDefaultSessionView: vi.fn(),
  saveDefaultSessionView: vi.fn()
}))

const mount = () => mountHookAsync(useMobileDefaultSessionViewPreference, undefined)

async function ticks(count: number, run: () => void = () => {}): Promise<void> {
  await act(async () => {
    run()
    for (let tick = 0; tick < count; tick += 1) {
      await Promise.resolve()
    }
  })
}

describe('useMobileDefaultSessionViewPreference', () => {
  beforeEach(() => {
    vi.mocked(loadDefaultSessionView).mockReset().mockResolvedValue('terminal')
    vi.mocked(saveDefaultSessionView).mockReset().mockResolvedValue(undefined)
  })

  it('keeps a fast toggle authoritative over the initial read', async () => {
    const initialLoad = deferredPromise<MobileSessionView>()
    vi.mocked(loadDefaultSessionView).mockReturnValue(initialLoad.promise)
    const hook = await mount()

    act(() => hook.current.setDefaultView('chat'))
    expect(hook.current.defaultView).toBe('chat')

    await ticks(1, () => initialLoad.resolve('terminal'))

    expect(hook.current.defaultView).toBe('chat')
    expect(saveDefaultSessionView).toHaveBeenCalledWith('chat')
  })

  it('submits every change immediately so shared persistence preserves event order', async () => {
    const firstSave = deferredPromise<void>()
    vi.mocked(saveDefaultSessionView)
      .mockImplementationOnce(() => firstSave.promise)
      .mockResolvedValue(undefined)
    const hook = await mount()

    act(() => hook.current.setDefaultView('chat'))
    await ticks(1)
    act(() => hook.current.setDefaultView('terminal'))
    act(() => hook.current.setDefaultView('chat'))
    await ticks(1)
    expect(saveDefaultSessionView).toHaveBeenCalledTimes(3)
    expect(saveDefaultSessionView).toHaveBeenNthCalledWith(2, 'terminal')
    expect(saveDefaultSessionView).toHaveBeenNthCalledWith(3, 'chat')

    await ticks(2, () => firstSave.resolve())
    expect(saveDefaultSessionView).toHaveBeenCalledTimes(3)
  })

  it('reloads the persisted value when the latest write fails', async () => {
    vi.mocked(saveDefaultSessionView).mockRejectedValue(new Error('storage unavailable'))
    const hook = await mount()

    await ticks(3, () => hook.current.setDefaultView('chat'))

    expect(hook.current.defaultView).toBe('terminal')
    expect(loadDefaultSessionView).toHaveBeenCalledTimes(2)
  })

  it('does not let an older failed write roll back a newer choice', async () => {
    const recoveryLoad = deferredPromise<MobileSessionView>()
    vi.mocked(loadDefaultSessionView)
      .mockResolvedValueOnce('terminal')
      .mockReturnValueOnce(recoveryLoad.promise)
    vi.mocked(saveDefaultSessionView)
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockResolvedValueOnce(undefined)
    const hook = await mount()

    act(() => hook.current.setDefaultView('chat'))
    await ticks(2)
    act(() => hook.current.setDefaultView('terminal'))

    await ticks(2, () => recoveryLoad.resolve('chat'))

    expect(hook.current.defaultView).toBe('terminal')
    expect(saveDefaultSessionView).toHaveBeenNthCalledWith(2, 'terminal')
  })

  it('submits the latest write before the Settings route unmounts', async () => {
    const firstSave = deferredPromise<void>()
    vi.mocked(saveDefaultSessionView)
      .mockImplementationOnce(() => firstSave.promise)
      .mockResolvedValueOnce(undefined)
    const hook = await mount()

    act(() => hook.current.setDefaultView('chat'))
    await ticks(1)
    act(() => hook.current.setDefaultView('terminal'))
    expect(saveDefaultSessionView).toHaveBeenNthCalledWith(2, 'terminal')
    hook.unmount()

    await ticks(2, () => firstSave.resolve())
  })
})
