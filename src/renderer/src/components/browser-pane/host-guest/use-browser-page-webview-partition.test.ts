// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { BrowserSessionProfile } from '../../../../../shared/browser-workspace-types'
import { getQuirkyProfileBrowserSessionPartition } from '../../../../../shared/quirky-profiles'
import { useBrowserPageWebviewPartition } from './use-browser-page-webview-partition'
import { registeredWebContentsIds, webviewRegistry } from './webview-registry'

const initialState = useAppStore.getState()
afterEach(() => {
  cleanup()
  webviewRegistry.get('page')?.remove()
  webviewRegistry.clear()
  registeredWebContentsIds.clear()
  vi.unstubAllGlobals()
  useAppStore.setState(initialState, true)
})

const work: BrowserSessionProfile = {
  id: 'work',
  scope: 'isolated',
  partition: getQuirkyProfileBrowserSessionPartition('local-default', 'work'),
  label: 'Work',
  source: null
}

function usePartition(browserPageId: string, routedPartition: string | null = null) {
  return useBrowserPageWebviewPartition({
    browserPageId,
    sessionProfileId: work.id,
    sessionPartition: null,
    routedPartition
  })
}

function admitGuest(): void {
  // SAFETY: the partition hook only needs this HTML element's attributes and guest id.
  const guest = document.createElement('webview') as Electron.WebviewTag
  guest.setAttribute('partition', work.partition)
  guest.getWebContentsId = () => 7
  document.body.append(guest)
  webviewRegistry.set('page', guest)
  registeredWebContentsIds.set('page', 7)
}

it('keeps only the exact admitted guest while the omission is being checked', async () => {
  const authority = Promise.withResolvers<string>()
  vi.stubGlobal('api', { browser: { sessionResolvePartition: () => authority.promise } })
  useAppStore.setState({
    activeQuirkyProfileId: 'local-default',
    browserSessionProfilesByHostId: { local: [work] }
  })
  admitGuest()
  const existing = renderHook(() => usePartition('page'))
  act(() => useAppStore.setState({ browserSessionProfilesByHostId: { local: [] } }))
  const fresh = renderHook(() => usePartition('new-page'))
  expect(existing.result.current).toBe(work.partition)
  expect(fresh.result.current).toBeNull()

  await act(async () => authority.resolve(work.partition))
  expect(existing.result.current).toBe(work.partition)
  expect(fresh.result.current).toBe(work.partition)
})

it.each(['deleted', 'old-default', 'unknown'] as const)(
  'refuses a missing profile when exact authority says %s',
  async (outcome) => {
    const authority = Promise.withResolvers<string | null>()
    vi.stubGlobal('api', { browser: { sessionResolvePartition: () => authority.promise } })
    useAppStore.setState({ activeQuirkyProfileId: 'local-default' })
    admitGuest()
    const { result } = renderHook(() => usePartition('page'))
    expect(result.current).toBe(work.partition)

    await act(async () => {
      if (outcome === 'unknown') {
        authority.reject(new Error('IPC handler unavailable'))
      } else {
        authority.resolve(outcome === 'deleted' ? null : 'persist:quirky-browser')
      }
    })
    expect(result.current).toBeNull()
  }
)

it('never reuses an old owner or route partition while checking a new scope', async () => {
  const authority = Promise.withResolvers<string>()
  vi.stubGlobal('api', { browser: { sessionResolvePartition: () => authority.promise } })
  useAppStore.setState({ activeQuirkyProfileId: 'local-default' })
  admitGuest()
  const { result, rerender } = renderHook(({ route }) => usePartition('page', route), {
    initialProps: { route: null as string | null }
  })
  expect(result.current).toBe(work.partition)
  rerender({ route: 'persist:verified-ssh-route' })
  expect(result.current).toBe('persist:verified-ssh-route')

  act(() => useAppStore.setState({ activeQuirkyProfileId: 'other-owner' }))
  rerender({ route: null })
  expect(result.current).toBeNull()
  await act(async () => authority.resolve(work.partition))
  expect(result.current).toBeNull()
})
