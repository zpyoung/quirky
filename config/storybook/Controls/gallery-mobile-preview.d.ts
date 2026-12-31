import type { ComponentType } from 'react'
import type { GalleryState, GalleryTheme, GalleryWidth } from './DesktopPreview'

export const MobilePreview: ComponentType<{
  state: GalleryState
  theme: GalleryTheme
  width: GalleryWidth
}>
