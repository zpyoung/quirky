import { getAppThemeEntries, getAppThemeBackgroundEntry } from './app-theme-search'
import type { SettingsSearchEntry } from './settings-search'
import { getTerminalAppearanceSearchEntries } from './terminal-search'
import {
  getLeftSidebarAppearanceEntry,
  getSidebarEntries,
  getWorkspaceCardLayoutEntry
} from './appearance-sidebar-search'
import { getSidebarSectionSeparatorEntry } from './fork-sidebar-section-separator/section-separator-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { catalogEntry } from './settings-search-catalog'
import { SHOW_UI_LANGUAGE_SETTING } from '@/i18n/supported-languages'
import { getStatusBarToggles } from './appearance-status-bar-search'
import { getUsagePercentageDisplayEntry } from './appearance-usage-percentage-search'
import { getMenuBarIconEntries, getSystemTrayEntries } from './appearance-system-presence-search'

export {
  getMenuBarIconEntries,
  getStatusBarToggles,
  getSystemTrayEntries,
  getUsagePercentageDisplayEntry
}

export const getThemeEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['71e06350b4', 'Theme'],
    description: ['0709c794f7', 'Choose how Quirky looks in the app window.'],
    keywords: {
      '262fe1d24f': 'dark',
      '44d873fd18': 'light',
      '3a9b69d734': 'system'
    }
  })
])

export const getLanguageEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('settings.appearance.language.', {
    title: ['title', 'Language'],
    description: ['description', 'Choose the language used by the Quirky interface.'],
    keywords: {
      title: 'Language',
      description: 'Choose the language used by the Quirky interface.',
      system: 'System',
      english: 'English',
      chinese: '中文（简体）',
      korean: '한국어',
      japanese: '日本語',
      spanish: 'Español',
      french: 'Français',
      'auto.components.settings.appearance.search.language.locale': 'locale',
      'auto.components.settings.appearance.search.language.i18n': 'i18n',
      'auto.components.settings.appearance.search.language.translation': 'translation'
    },
    extraKeywords: [
      // Why: the native word for "language" only reaches search via the localized
      // title in its own UI locale — index each here so speakers can find (and
      // switch to) their language whatever the current interface locale is.
      '语言',
      '語言',
      '언어',
      '言語',
      'Idioma',
      'Langue'
    ]
  })
])

export const getZoomEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['c5e933970f', 'UI Zoom'],
    description: ['adddb91a3d', 'Scale the entire application interface.'],
    keywords: {
      '3ae5de6101': 'zoom',
      '0952091186': 'scale',
      '0c83659f48': 'shortcut'
    }
  })
])

export const getTypographyEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['ddb991024d', 'IDE Font'],
    description: ['07c7c38fac', 'Choose the font used by the Quirky interface.'],
    keywords: {
      '24094af355': 'font',
      a0e09aed9c: 'typeface',
      '8b36fb3f64': 'typography',
      fab91464dd: 'ide',
      '1f2880a9d5': 'quirky',
      '5095258df2': 'interface',
      '36e006efc1': 'app',
      '2f12e1aa3a': 'ui'
    }
  })
])

export const getFollowSymlinkedDirectoriesEntry = (): SettingsSearchEntry =>
  catalogEntry('settings.followSymlinkedDirectoriesKeywords.', {
    title: ['settings.followSymlinkedDirectories', 'Follow symlinked directories'],
    description: [
      'settings.followSymlinkedDirectoriesDescription',
      'Search linked folders in Quick Open and expand local linked folders in File Explorer.'
    ],
    keywords: {
      symlink: 'symlink',
      linkedFolder: 'linked folder',
      quickOpen: 'quick open',
      fileExplorer: 'file explorer'
    }
  })

export const getLayoutEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['f8129fb544', 'Show Git-Ignored Files'],
    description: ['7164edf71a', 'Dim files matched by .gitignore in the file explorer.'],
    keywords: {
      bce3ac317a: 'git',
      '08c86bf58e': 'gitignore',
      '9f2df826ac': 'ignored',
      c1bca1885a: 'file explorer',
      '5bff6a2ef0': 'sidebar',
      '648eeada79': 'hide'
    }
  }),
  getFollowSymlinkedDirectoriesEntry()
])

export const getTitlebarEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['fdd31b00d0', 'Titlebar App Name'],
    description: ['18b4c4c30b', 'Show Quirky in the titlebar.'],
    keywords: {
      bed343b03e: 'titlebar',
      '1f2880a9d5': 'quirky',
      '36e006efc1': 'app',
      '51f957ce39': 'name',
      a895d0f938: 'brand'
    }
  })
])

export const getStatusBarEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  getUsagePercentageDisplayEntry(),
  ...getStatusBarToggles().map(({ title, description, keywords }) => ({
    title,
    description,
    keywords
  }))
])

export { getLeftSidebarAppearanceEntry, getSidebarEntries }

export const getAppIconEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['2b313598c6', 'App Icon'],
    description: ['e80c2af428', 'Choose the app icon shown in the Dock and window switcher.'],
    keywords: {
      '2cfb3420c0': 'app icon',
      '1f2880a9d5': 'quirky',
      d18b54ca90: 'dock',
      e5bc35d59e: 'window',
      '651f35b2c6': 'switcher',
      f586abfa35: 'blue'
    }
  })
])

const getAppearanceSectionEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.AppearancePane.interfaceTitle', 'Interface')
  },
  {
    title: translate('auto.components.settings.AppearancePane.terminalTitle', 'Terminal')
  },
  {
    title: translate(
      'auto.components.settings.AppearancePane.windowSidebarTitle',
      'Window & Sidebar'
    ),
    description: translate(
      'auto.components.settings.AppearancePane.windowSidebarSummary',
      'Sidebar, status bar, and file explorer'
    )
  }
])

type AppearancePaneSearchOptions = {
  showDesktopThemeImports?: boolean
  showSystemTray?: boolean
  showMenuBarIcon?: boolean
  showWorkspaceCardLayout?: boolean
}

export function getAppearancePaneSearchEntries(
  options: AppearancePaneSearchOptions = {}
): SettingsSearchEntry[] {
  return [
    ...getAppearanceSectionEntries(),
    ...getThemeEntries(),
    ...getAppThemeEntries(),
    ...(options.showDesktopThemeImports === false ? [] : [getAppThemeBackgroundEntry()]),
    ...(SHOW_UI_LANGUAGE_SETTING ? getLanguageEntries() : []),
    ...getTypographyEntries(),
    ...getZoomEntries(),
    ...getTerminalAppearanceSearchEntries(options),
    ...getLayoutEntries(),
    ...getTitlebarEntries(),
    ...getStatusBarEntries(),
    getSidebarSectionSeparatorEntry(),
    ...getSidebarEntries(),
    ...(options.showWorkspaceCardLayout === false ? [] : [getWorkspaceCardLayoutEntry()]),
    ...getAppIconEntries(),
    ...getSystemTrayEntries(options),
    ...getMenuBarIconEntries(options)
  ]
}
