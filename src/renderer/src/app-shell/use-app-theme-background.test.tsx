// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppThemeBackgroundImage } from '../../../shared/app-theme-background'
import { getDefaultSettings } from '../../../shared/constants'
import { useAppThemeBackgroundStore } from '@/lib/app-theme-background'
import { useAppStore } from '../store'
import { useAppThemeBackground } from './use-app-theme-background'

const image: AppThemeBackgroundImage = { mimeType: 'image/png', base64: 'YQ==' }
const initialState = useAppStore.getState()
const root = document.documentElement
const read = vi.fn<() => Promise<AppThemeBackgroundImage | null>>()
let changed: (() => void) | undefined
let reducedTransparency: EventTarget & { matches: boolean }

beforeEach(() => {
  read.mockReset().mockResolvedValue(image)
  changed = undefined
  vi.stubGlobal('api', {
    appThemeBackground: {
      read,
      onChanged: (listener: () => void) => {
        changed = listener
        return () => {
          changed = undefined
        }
      }
    }
  })
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode = vi.fn().mockResolvedValue(undefined)
    }
  )
  reducedTransparency = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => reducedTransparency)
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp'), terminalBackgroundOpacity: 1 }
  })
})

afterEach(() => {
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
})

it('loads only for translucent panes and clears when reduced transparency is enabled', async () => {
  const { unmount } = renderHook(useAppThemeBackground)
  expect(read).not.toHaveBeenCalled()
  act(() => {
    useAppStore.setState({
      settings: { ...getDefaultSettings('/tmp'), terminalBackgroundOpacity: 0 }
    })
  })
  await waitFor(() => expect(useAppThemeBackgroundStore.getState().active).toBe(true))
  expect(root.style.getPropertyValue('--app-theme-background-image')).toContain('data:image/png;')
  expect(root.style.getPropertyValue('--app-theme-background-surface-opacity')).toBe('0')

  act(() => {
    reducedTransparency.matches = true
    reducedTransparency.dispatchEvent(new Event('change'))
  })
  expect(root.hasAttribute('data-app-theme-background')).toBe(false)
  expect(useAppThemeBackgroundStore.getState().active).toBe(false)
  expect(read).toHaveBeenCalledTimes(1)
  unmount()
})

it('does not repaint an older image after it is removed during a pending read', async () => {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp'), terminalBackgroundOpacity: 0.5 }
  })
  const pending = Promise.withResolvers<AppThemeBackgroundImage>()
  read.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(null)
  const { unmount } = renderHook(useAppThemeBackground)
  await act(async () => changed?.())
  await act(async () => pending.resolve(image))
  expect(root.style.getPropertyValue('--app-theme-background-image')).toBe('')
  expect(useAppThemeBackgroundStore.getState().active).toBe(false)
  unmount()
})
