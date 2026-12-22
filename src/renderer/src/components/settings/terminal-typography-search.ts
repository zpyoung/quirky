import { catalog } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

const getTerminalTypographySearchEntryCatalog = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['5930244899', 'Font Size'],
      description: ['0fe0073f0c', 'Default terminal font size for new panes and live updates.'],
      keywords: {
        f66a7cf715: 'terminal',
        '103cdb862f': 'typography',
        '33031c1465': 'text size'
      }
    },
    {
      title: ['e989914ad6', 'Font Family'],
      description: ['0acdc17891', 'Default terminal font family for new panes and live updates.'],
      keywords: {
        f66a7cf715: 'terminal',
        '103cdb862f': 'typography',
        b0bb76ae6b: 'font'
      }
    },
    {
      title: ['28ea41bd2d', 'Font Weight'],
      description: ['98c18f2c77', 'Controls the terminal text font weight.'],
      keywords: {
        f66a7cf715: 'terminal',
        '103cdb862f': 'typography',
        '20ce287cc6': 'weight'
      }
    },
    {
      title: ['0f2fb0cb74', 'Line Height'],
      description: ['36a1b38bc8', 'Controls the terminal line height multiplier.'],
      keywords: {
        f66a7cf715: 'terminal',
        '103cdb862f': 'typography',
        '7341e3d00e': 'line height',
        b2f52cb96c: 'spacing'
      }
    },
    {
      title: ['58da1ae45d', 'Font Ligatures'],
      description: [
        '893aa92997',
        'Render programming ligatures (e.g. => → ≠ ≥) for fonts that ship them. "Auto" enables ligatures only for known ligature fonts (Fira Code, JetBrains Mono, Cascadia Code, Iosevka, etc.).'
      ],
      keywords: {
        f66a7cf715: 'terminal',
        '103cdb862f': 'typography',
        afc8d5f790: 'ligatures',
        '7ab424c4d3': 'ligature',
        '7f7640c29e': 'fira code',
        '35c2311a33': 'jetbrains mono',
        e3aeea308e: 'cascadia code',
        '6ded6297fe': 'iosevka',
        a16224d16a: 'calt',
        d5e6c7fab1: 'font features'
      }
    }
  ]
)

export const getTerminalTypographySearchEntries = createLocalizedCatalog(() => [
  ...getTerminalTypographySearchEntryCatalog()
])

export const getTerminalAdvancedTypographySearchEntries = createLocalizedCatalog(() =>
  getTerminalTypographySearchEntryCatalog().slice(2)
)

export const getTerminalBoldBrightSearchEntry = catalog('components.settings.terminal.search.', [
  {
    title: ['components.settings.TerminalRendering.boldBrightTitle', 'Bold text in bright colors'],
    description: [
      'components.settings.TerminalRendering.boldBrightDescription',
      'Draw bold text in the bright variant of the eight base ANSI colors. Turn off to keep them in their normal colors.'
    ],
    keywords: {
      'auto.components.settings.terminal.search.f66a7cf715': 'terminal',
      bold: 'bold',
      bright: 'bright',
      ansi: 'ansi',
      'auto.components.settings.terminal.search.minimumContrast.colors': 'colors'
    }
  }
])

export const getTerminalRenderingSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['13a2502dfc', 'GPU Acceleration'],
      description: [
        '8f9f953de7',
        'Controls whether the terminal uses xterm.js WebGL rendering. Auto tries WebGL when the renderer is supported, with conservative fallback for software or unknown GPU renderers.'
      ],
      keywords: {
        f66a7cf715: 'terminal',
        db82cb13b0: 'gpu',
        '4b4e80d850': 'acceleration',
        '6cddc858ba': 'webgl',
        fffa9ab980: 'renderer',
        bc7ae1f7c0: 'rendering',
        '7d924d870d': 'graphics',
        '1abcf4d7de': 'linux'
      }
    },
    {
      title: ['auto.components.settings.terminal.search.minimumContrast.title', 'Color Contrast'],
      description: [
        'auto.components.settings.terminal.search.minimumContrast.description',
        'Improve text readability or preserve the colors chosen by terminal programs.'
      ],
      keywords: {
        f66a7cf715: 'terminal',
        'auto.components.settings.terminal.search.minimumContrast.contrast': 'contrast',
        'auto.components.settings.terminal.search.minimumContrast.minimum': 'minimum',
        'auto.components.settings.terminal.search.minimumContrast.ratio': 'ratio',
        'auto.components.settings.terminal.search.minimumContrast.readability': 'readability',
        'auto.components.settings.terminal.search.minimumContrast.wcag': 'wcag',
        'auto.components.settings.terminal.search.minimumContrast.powerline': 'powerline',
        'auto.components.settings.terminal.search.minimumContrast.statusline': 'statusline',
        'auto.components.settings.terminal.search.minimumContrast.dim': 'dim',
        'auto.components.settings.terminal.search.minimumContrast.colors': 'colors'
      }
    },
    getTerminalBoldBrightSearchEntry
  ]
)

export const getTerminalCursorSearchEntries = catalog('auto.components.settings.terminal.search.', [
  {
    title: ['97bcfff662', 'Cursor Shape'],
    description: ['275a9d6395', 'Default cursor appearance for Quirky terminal panes.'],
    keywords: {
      f66a7cf715: 'terminal',
      '6eaf7ee0e4': 'cursor',
      a6e9dcc829: 'bar',
      '015c82349f': 'block',
      eefd1d8332: 'underline'
    }
  },
  {
    title: ['b03d01fd49', 'Blinking Cursor'],
    description: ['a27f6edf52', 'Uses the blinking variant of the selected cursor shape.'],
    keywords: {
      f66a7cf715: 'terminal',
      '6eaf7ee0e4': 'cursor',
      '25f606d9e5': 'blink'
    }
  },
  {
    title: ['7f1e356a54', 'Cursor Opacity'],
    description: ['d4f7d1ce5c', 'Opacity of the terminal cursor.'],
    keywords: {
      f66a7cf715: 'terminal',
      '6eaf7ee0e4': 'cursor',
      '46d99ef4bb': 'opacity',
      '4f7f8f28ca': 'transparency'
    }
  }
])
