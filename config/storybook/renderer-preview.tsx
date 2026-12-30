import { type ReactNode, useLayoutEffect } from 'react'
import { I18nextProvider } from 'react-i18next'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { i18n } from '@/i18n/i18n'
import { applyDocumentTheme } from '@/lib/document-theme'
import type { StoryEnvironment } from './environment'

export function RendererPreview({
  children,
  theme
}: {
  children: ReactNode
  theme: StoryEnvironment['theme']
}): React.JSX.Element {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') {
      return
    }
    const root = document.documentElement
    const wasDark = root.classList.contains('dark')
    const wasLight = root.classList.contains('light')
    const colorScheme = root.style.getPropertyValue('color-scheme')
    const priority = root.style.getPropertyPriority('color-scheme')

    // Radix and other renderer overlays mount outside the story's DOM subtree.
    applyDocumentTheme(theme, { root, disableTransitions: false })
    root.style.setProperty('color-scheme', theme)

    return () => {
      root.classList.toggle('dark', wasDark)
      root.classList.toggle('light', wasLight)
      if (colorScheme) {
        root.style.setProperty('color-scheme', colorScheme, priority)
      } else {
        root.style.removeProperty('color-scheme')
      }
    }
  }, [theme])

  return (
    <I18nextProvider i18n={i18n}>
      <TooltipProvider>
        <ConfirmationDialogProvider>{children}</ConfirmationDialogProvider>
      </TooltipProvider>
    </I18nextProvider>
  )
}
