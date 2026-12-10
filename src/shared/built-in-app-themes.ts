import type { AppColorMode } from './app-theme-settings'

export type AppThemeSeed = {
  background: string
  foreground: string
  rail: string
  card?: string
  popover?: string
  raised?: string
  hover?: string
  mutedForeground?: string
  border?: string
  input?: string
  primary: string
  primaryForeground?: string
  ring?: string
}

type BuiltInAppTheme = { id: string; label: string; mode: AppColorMode; seed: AppThemeSeed }

// App chrome colors from the GitHub and VS Code theme ports. See resources/theme-notices.txt.
export const BUILT_IN_APP_THEMES: readonly BuiltInAppTheme[] = [
  {
    id: 'github-dark-default',
    label: 'GitHub Dark Default',
    mode: 'dark',
    seed: {
      background: '#0d1117',
      foreground: '#e6edf3',
      rail: '#010409',
      popover: '#161b22',
      hover: '#171b22',
      mutedForeground: '#7d8590',
      border: '#30363d',
      primary: '#238636',
      primaryForeground: '#ffffff',
      ring: '#1f6feb'
    }
  },
  {
    id: 'github-dark-dimmed',
    label: 'GitHub Dark Dimmed',
    mode: 'dark',
    seed: {
      background: '#22272e',
      foreground: '#adbac7',
      rail: '#1c2128',
      popover: '#2d333b',
      hover: '#292e36',
      mutedForeground: '#848f9b',
      border: '#444c56',
      primary: '#347d39',
      primaryForeground: '#ffffff',
      ring: '#316dca'
    }
  },
  {
    id: 'github-dark-high-contrast',
    label: 'GitHub Dark High Contrast',
    mode: 'dark',
    seed: {
      background: '#0a0c10',
      foreground: '#f0f3f6',
      rail: '#010409',
      popover: '#272b33',
      hover: '#191c21',
      mutedForeground: '#f0f3f6',
      border: '#7a828e',
      primary: '#09b43a',
      primaryForeground: '#0a0c10',
      ring: '#409eff'
    }
  },
  {
    id: 'github-light-default',
    label: 'GitHub Light Default',
    mode: 'light',
    seed: {
      background: '#ffffff',
      foreground: '#1f2328',
      rail: '#f6f8fa',
      hover: '#f4f6f8',
      mutedForeground: '#656d76',
      border: '#d0d7de',
      primary: '#1f883d',
      primaryForeground: '#ffffff',
      ring: '#0969da'
    }
  },
  {
    id: 'github-light-high-contrast',
    label: 'GitHub Light High Contrast',
    mode: 'light',
    seed: {
      background: '#ffffff',
      foreground: '#0e1116',
      rail: '#ffffff',
      hover: '#e7ecf0',
      mutedForeground: '#0e1116',
      border: '#20252c',
      primary: '#055d20',
      primaryForeground: '#ffffff',
      ring: '#0349b4'
    }
  },
  {
    id: 'vs-code-dark-modern',
    label: 'VS Code Dark Modern',
    mode: 'dark',
    seed: {
      background: '#1f1f1f',
      foreground: '#cccccc',
      rail: '#181818',
      popover: '#202020',
      raised: '#313131',
      mutedForeground: '#9d9d9d',
      border: '#2b2b2b',
      input: '#3c3c3c',
      primary: '#0078d4',
      primaryForeground: '#ffffff'
    }
  },
  {
    id: 'vs-code-dark',
    label: 'VS Code Dark+',
    mode: 'dark',
    seed: {
      background: '#1e1e1e',
      foreground: '#d4d4d4',
      rail: '#252526',
      popover: '#252526',
      border: '#303031',
      primary: '#0e639c',
      primaryForeground: '#ffffff',
      ring: '#007fd4'
    }
  },
  {
    id: 'vs-code-light-modern',
    label: 'VS Code Light Modern',
    mode: 'light',
    seed: {
      background: '#ffffff',
      foreground: '#3b3b3b',
      rail: '#f8f8f8',
      popover: '#f8f8f8',
      hover: '#f2f2f2',
      border: '#e5e5e5',
      input: '#cecece',
      primary: '#005fb8',
      primaryForeground: '#ffffff'
    }
  },
  {
    id: 'vs-code-light',
    label: 'VS Code Light+',
    mode: 'light',
    seed: {
      background: '#ffffff',
      foreground: '#000000',
      rail: '#f3f3f3',
      hover: '#e8e8e8',
      border: '#d4d4d4',
      primary: '#007acc',
      primaryForeground: '#ffffff',
      ring: '#0090f1'
    }
  }
]
