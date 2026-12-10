import type { AppThemePalette } from '../../../shared/app-theme-palette'
import { resolveAppThemePalette, type AppThemeSettings } from '../../../shared/resolve-app-theme'
import { applyDocumentTheme } from './document-theme'
import { getSystemPrefersDark } from './terminal-theme'

const tokenRoles = {
  '--background': 'background',
  '--foreground': 'foreground',
  '--card': 'card',
  '--card-foreground': 'foreground',
  '--popover': 'popover',
  '--popover-foreground': 'foreground',
  '--muted': 'raised',
  '--muted-foreground': 'mutedForeground',
  '--secondary': 'raised',
  '--secondary-foreground': 'foreground',
  '--accent': 'hover',
  '--accent-foreground': 'foreground',
  '--border': 'border',
  '--input': 'input',
  '--primary': 'primary',
  '--primary-foreground': 'primaryForeground',
  '--ring': 'ring',
  '--sidebar': 'rail',
  '--sidebar-foreground': 'foreground',
  '--sidebar-primary': 'primary',
  '--sidebar-primary-foreground': 'primaryForeground',
  '--sidebar-accent': 'hover',
  '--sidebar-accent-foreground': 'foreground',
  '--sidebar-border': 'border',
  '--sidebar-ring': 'ring',
  '--worktree-sidebar': 'rail',
  '--worktree-sidebar-foreground': 'foreground',
  '--worktree-sidebar-accent': 'hover',
  '--worktree-sidebar-accent-foreground': 'foreground',
  '--worktree-sidebar-border': 'border',
  '--worktree-sidebar-ring': 'ring',
  '--code-background': 'raised',
  '--code-header': 'hover',
  '--link': 'link',
  '--tab-group-split-divider': 'ring',
  '--tab-group-split-divider-strong': 'link'
} satisfies Record<string, keyof AppThemePalette>

const tokenEntries = Object.entries(tokenRoles)

export function paintAppTheme(
  theme: NonNullable<AppThemeSettings['theme']>,
  palette: AppThemePalette | null,
  disableTransitions = true
): void {
  const root = document.documentElement
  if (palette) {
    for (const [token, role] of tokenEntries) {
      root.style.setProperty(token, palette[role])
    }
    root.setAttribute('data-app-palette', '')
  } else if (root.hasAttribute('data-app-palette')) {
    for (const [token] of tokenEntries) {
      root.style.removeProperty(token)
    }
    root.removeAttribute('data-app-palette')
  }
  if (disableTransitions) {
    applyDocumentTheme(palette?.mode ?? theme)
  } else {
    applyDocumentTheme(palette?.mode ?? theme, { disableTransitions })
  }
}

export function paintStoredAppTheme(settings: AppThemeSettings | null): void {
  paintAppTheme(
    settings?.theme ?? 'system',
    resolveAppThemePalette(settings, getSystemPrefersDark()),
    false
  )
}
