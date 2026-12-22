import { catalog, catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getTerminalLimitSearchEntry = createLocalizedCatalog(() =>
  catalogEntry('settings.terminal.limit.', {
    title: ['label', 'Maximum running terminals'],
    description: [
      'description',
      'Limits new terminals across projects on this host. Lowering the limit leaves running terminals open.'
    ],
    keywords: {
      keywordCapacity: 'capacity',
      'auto.components.settings.terminal.advanced.platform.search.56cb24541e': 'PTY'
    }
  })
)

export const getTerminalAdvancedSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    getTerminalLimitSearchEntry,
    {
      title: ['7674e758e1', 'Scrollback Rows'],
      description: ['f7d56b6281', 'Retained desktop terminal rows.'],
      keywords: {
        f66a7cf715: 'terminal',
        cde233f5da: 'scrollback',
        rows: 'rows',
        fffdff40a7: 'buffer',
        '56fff3d113': 'memory'
      }
    },
    {
      title: ['957a0203fc', 'Word Separators'],
      description: [
        '3ab64c47d8',
        'Characters treated as word boundaries for double-click selection.'
      ],
      keywords: {
        '7286cd2566': 'word',
        d4aeafac10: 'separator',
        '4ed3e239a8': 'boundary',
        d2a366c7f9: 'double-click',
        affb14efd4: 'selection'
      }
    }
  ]
)

export const getTerminalMacOptionSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['9bd7229927', 'Option as Alt'],
      description: [
        '1f8b00f5ce',
        "Controls whether the macOS Option key sends Alt/Esc sequences or composes characters. Mirrors Ghostty's macos-option-as-alt."
      ],
      keywords: {
        f66a7cf715: 'terminal',
        b37edfc65a: 'option',
        c4427dc5ff: 'alt',
        '38f1b4f4cb': 'key',
        '7ace5beec9': 'meta',
        '983d45cf4c': 'compose',
        '1ab57a0fbd': 'mac',
        d8d6f7a3c5: 'macos',
        abaa24752d: 'keyboard',
        dd4f6cb541: 'german',
        b3b94cfcb5: 'international',
        fae142a354: 'readline'
      },
      extraKeywords: [
        // Why: product name stays untranslated so search matches "Ghostty".
        'Ghostty',
        'ghostty'
      ]
    }
  ]
)

export const getTerminalMacYenSearchEntries = catalog('auto.components.settings.terminal.search.', [
  {
    title: ['694b8764ac', 'JIS Yen (¥) to Backslash (\\)'],
    description: [
      '063914c486',
      'Controls whether pressing the JIS Yen (¥) key sends a backslash (\\) instead.'
    ],
    keywords: {
      f66a7cf715: 'terminal',
      '9c35f56625': 'yen',
      '98059d0944': 'backslash',
      '24f7977756': 'japanese',
      abaa24752d: 'keyboard',
      '1ab57a0fbd': 'mac',
      d8d6f7a3c5: 'macos',
      b495dc6a9f: 'jis',
      '4cec42dbf7': 'intl'
    }
  }
])

export const getTerminalGhosttyImportSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['a979df0083', 'Import from Ghostty'],
      description: ['73e9422f19', 'One-time import of supported Ghostty terminal settings.'],
      keywords: {
        fd752b3cac: 'import',
        f66a7cf715: 'terminal',
        '2ade3ea490': 'config',
        '10f9fb6fea': 'settings'
      },
      extraKeywords: [
        // Why: product name stays untranslated so search matches "Ghostty".
        'Ghostty',
        'ghostty'
      ]
    }
  ]
)
