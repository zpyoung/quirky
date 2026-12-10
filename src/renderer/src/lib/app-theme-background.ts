import { create } from 'zustand'
import type { AppThemeBackgroundImage } from '../../../shared/app-theme-background'

export const useAppThemeBackgroundStore = create<{ active: boolean }>(() => ({ active: false }))

export function terminalUsesAppThemeBackground(container: HTMLElement | null): boolean {
  return container?.closest('[data-terminal-overlay-tab-id]') != null
}

export async function decodeAppThemeBackground(image: AppThemeBackgroundImage): Promise<string> {
  const source = `data:${image.mimeType};base64,${image.base64}`
  const decoded = new Image()
  decoded.src = source
  await decoded.decode()
  return source
}
