import { useEffect, useState } from 'react'
import { decodeAppThemeBackground, useAppThemeBackgroundStore } from '@/lib/app-theme-background'
import { useAppStore } from '../store'
import './app-theme-background.css'

const REDUCE_TRANSPARENCY = '(prefers-reduced-transparency: reduce)'
const IMAGE_PROPERTY = '--app-theme-background-image'
const OPACITY_PROPERTY = '--app-theme-background-surface-opacity'

/** Mount once in the desktop workbench document. */
export function useAppThemeBackground(): void {
  const api = window.api?.appThemeBackground
  const opacity = useAppStore((state) => state.settings?.terminalBackgroundOpacity ?? 1)
  const [reducedTransparency, setReducedTransparency] = useState(
    () => window.matchMedia?.(REDUCE_TRANSPARENCY)?.matches ?? false
  )
  const enabled = api !== undefined && !reducedTransparency && opacity >= 0 && opacity < 1

  useEffect(() => {
    const media = api ? window.matchMedia?.(REDUCE_TRANSPARENCY) : undefined
    if (!media) {
      return undefined
    }
    const update = (): void => setReducedTransparency(media.matches)
    media.addEventListener('change', update)
    update()
    return () => media.removeEventListener('change', update)
  }, [api])

  useEffect(() => {
    if (!enabled || !api) {
      return
    }
    const root = document.documentElement
    let revision = 0
    const paint = (url: string | null): void => {
      if (url) {
        root.style.setProperty(IMAGE_PROPERTY, `url("${url}")`)
      } else {
        root.style.removeProperty(IMAGE_PROPERTY)
      }
      root.toggleAttribute('data-app-theme-background', url !== null)
      if (useAppThemeBackgroundStore.getState().active !== (url !== null)) {
        useAppThemeBackgroundStore.setState({ active: url !== null })
      }
    }
    const load = async (): Promise<void> => {
      const request = ++revision
      let url: string | null = null
      try {
        const image = await api.read()
        if (request !== revision) {
          return
        }
        if (image) {
          url = await decodeAppThemeBackground(image)
        }
      } catch {
        // A missing or corrupt asset must not switch panes to transparent rendering.
      }
      if (request === revision) {
        paint(url)
      }
    }
    const unsubscribe = api.onChanged(() => void load())
    void load()
    return () => {
      revision++
      unsubscribe()
      paint(null)
    }
  }, [api, enabled])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const root = document.documentElement
    root.style.setProperty(OPACITY_PROPERTY, String(opacity))
    return () => {
      root.style.removeProperty(OPACITY_PROPERTY)
    }
  }, [enabled, opacity])
}
