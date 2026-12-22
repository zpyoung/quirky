import { catalog } from './settings-search-catalog'

export const getTerminalClipboardSearchEntries = catalog(
  'auto.components.settings.terminal.clipboard.search.',
  [
    {
      title: ['3bdc84f059', 'Copy on Select'],
      description: [
        'components.settings.terminal.clipboard.search.copyOnSelectDescription',
        'Automatically copy text you select in a terminal or chat to the clipboard as soon as the selection is made.'
      ],
      keywords: {
        '10d73e22d3': 'clipboard',
        a38508c419: 'copy',
        '797fdfe4ca': 'select',
        c38c18be15: 'selection',
        'components.settings.terminal.clipboard.search.highlight': 'highlight',
        'components.settings.terminal.clipboard.search.chat': 'chat',
        '664789b73a': 'auto',
        e87c6d776d: 'automatic',
        '737cef6de1': 'x11',
        cf83ac3dbd: 'linux',
        '4043e294d2': 'gnome',
        '5fb3512e8c': 'paste'
      }
    },
    {
      title: ['74db8721e4', 'Allow TUI Clipboard Writes (OSC 52)'],
      description: [
        '459fea094a',
        'Let programs in the terminal copy to the system clipboard through OSC 52, including over SSH.'
      ],
      keywords: {
        '62d1208b90': 'osc 52',
        '9dfc125cd3': 'osc52',
        '10d73e22d3': 'clipboard',
        '5ffcd13c90': 'tmux',
        '2061d8db1a': 'neovim',
        '64533e30cc': 'nvim',
        '9fda309db9': 'fzf',
        '043b32faa1': 'ssh',
        d106f44fb4: 'remote',
        a38508c419: 'copy',
        '5fb3512e8c': 'paste'
      },
      extraKeywords: [
        // englishOnly: a product name; localizing it would index a word nobody types.
        'zellij',
        'grok'
      ]
    },
    {
      title: ['components.settings.TerminalInteraction.copyTrimsGutter', 'Trim Gutter on Copy'],
      description: [
        'components.settings.TerminalInteraction.copyTrimsGutterDescription',
        'Drop the left gutter agent output is painted behind, so copied text is not indented. Only the indent every selected line shares is removed.'
      ],
      keywords: {
        '10d73e22d3': 'clipboard',
        a38508c419: 'copy',
        'components.settings.terminal.clipboard.search.gutter': 'gutter',
        'components.settings.terminal.clipboard.search.indent': 'indent',
        'components.settings.terminal.clipboard.search.margin': 'margin',
        'components.settings.terminal.clipboard.search.leading': 'leading',
        'components.settings.terminal.clipboard.search.whitespace': 'whitespace',
        'components.settings.terminal.clipboard.search.spaces': 'spaces',
        c38c18be15: 'selection',
        '5fb3512e8c': 'paste'
      }
    }
  ]
)
