import { catalog } from './settings-search-catalog'

export const getTerminalDarkThemeSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['ec07ce9b02', 'Dark Theme'],
      description: ['13f6310dd3', 'Choose the terminal theme used in dark mode.'],
      keywords: {
        f66a7cf715: 'terminal',
        '0ce176909a': 'theme',
        f785374072: ['dark', 'dark terminal theme'],
        '7718d70356': 'preview'
      }
    },
    {
      title: ['8987db7ff2', 'Dark Divider Color'],
      description: ['9c32726f47', 'Controls the split divider line between panes in dark mode.'],
      keywords: {
        f66a7cf715: 'terminal',
        '781f49d942': 'divider',
        f785374072: 'dark',
        '674b7c8436': 'color'
      }
    }
  ]
)

export const getTerminalThemeTargetSearchEntries = catalog(
  'auto.components.settings.terminal.search.theme_target.',
  [
    {
      title: ['title', 'Theme Mode'],
      keywords: {
        'auto.components.settings.terminal.search.f66a7cf715': 'terminal',
        'auto.components.settings.terminal.search.0ce176909a': 'theme',
        keyword_target: 'target',
        keyword_editing: 'editing'
      }
    }
  ]
)

export const getTerminalLightThemeSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['match_dark_mode_title', 'Match dark mode'],
      description: ['f268092ee3', 'Light mode can use its own terminal theme.'],
      keywords: {
        f66a7cf715: 'terminal',
        da864e6cec: 'light mode',
        match_dark_mode_title: [
          'Match dark mode',
          'Customize Light Mode',
          'Use separate light theme',
          'Use Separate Theme In Light Mode',
          'Match dark mode terminal theme'
        ],
        '0ce176909a': 'theme'
      }
    },
    {
      title: ['1d89457764', 'Light Theme'],
      description: ['1dee533bd9', 'Choose the theme used when Quirky is in light mode.'],
      keywords: {
        f66a7cf715: 'terminal',
        '0ce176909a': ['theme', 'light terminal theme'],
        '411229c636': 'light',
        '7718d70356': 'preview'
      }
    },
    {
      title: ['595b97b446', 'Light Divider Color'],
      description: ['77d9f9cd55', 'Controls the split divider line between panes in light mode.'],
      keywords: {
        f66a7cf715: 'terminal',
        '781f49d942': 'divider',
        '411229c636': 'light',
        '674b7c8436': 'color'
      }
    }
  ]
)

export const getTerminalYamlImportSearchEntries = catalog(
  'auto.components.settings.terminal.search.yaml_import.',
  [
    {
      title: ['title', 'Import from YAML'],
      description: ['description', 'Import theme YAML files as Quirky terminal themes.'],
      keywords: {
        keyword_yaml: 'yaml',
        'auto.components.settings.terminal.search.fd752b3cac': 'import',
        'auto.components.settings.terminal.search.f66a7cf715': 'terminal',
        'auto.components.settings.terminal.search.0ce176909a': 'theme',
        'auto.components.settings.terminal.search.warp_import.keyword_themes': 'themes',
        keyword_custom: 'custom'
      }
    }
  ]
)

export const getTerminalWarpImportSearchEntries = catalog(
  'auto.components.settings.terminal.search.warp_import.',
  [
    {
      title: ['title', 'Import from Warp'],
      description: ['description', 'Import Warp themes as Quirky terminal themes.'],
      keywords: {
        keyword_warp: 'warp',
        'auto.components.settings.terminal.search.fd752b3cac': 'import',
        'auto.components.settings.terminal.search.f66a7cf715': 'terminal',
        'auto.components.settings.terminal.search.0ce176909a': 'theme',
        keyword_themes: 'themes',
        keyword_yaml: 'yaml',
        keyword_legacy_title: 'Import themes from Warp'
      }
    }
  ]
)
