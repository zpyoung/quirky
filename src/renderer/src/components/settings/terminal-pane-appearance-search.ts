import { getTerminalClipboardSearchEntries } from './terminal-clipboard-search'
import { catalog } from './settings-search-catalog'

export const getTerminalPaneAppearanceSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['72bbcbd1dd', 'Inactive Pane Opacity'],
      description: ['18dd5026c6', 'Opacity applied to panes that are not currently active.'],
      keywords: {
        '846a7a1204': 'pane',
        '46d99ef4bb': 'opacity',
        '6c4c85ba43': 'dimming'
      }
    },
    {
      title: ['2d5ab88b7c', 'Divider Thickness'],
      description: ['e58d4040d0', 'Thickness of the pane divider line.'],
      keywords: {
        '846a7a1204': 'pane',
        '781f49d942': 'divider',
        f637a7dee9: 'thickness'
      }
    }
  ]
)

export const getTerminalScrollOnUserInputSearchEntry = catalog(
  'components.settings.terminal.search.',
  [
    {
      title: [
        'components.settings.TerminalInteraction.scrollOnUserInput',
        'Scroll to Bottom on Input'
      ],
      description: [
        'components.settings.TerminalInteraction.scrollOnUserInputDescription',
        'Typing or pasting while scrolled up jumps to the latest output. Turn off to keep your place.'
      ],
      keywords: {
        'auto.components.settings.terminal.search.39ea7c0d28': 'terminal',
        'auto.components.settings.terminal.search.scroll': 'scroll',
        typing: 'typing',
        input: 'input',
        'auto.components.settings.terminal.clipboard.search.5fb3512e8c': 'paste',
        jump: 'jump',
        bottom: 'bottom',
        scrollback: 'scrollback',
        snap: 'snap',
        position: 'position'
      }
    }
  ]
)

export const getTerminalPaneInteractionSearchEntries = catalog(
  'auto.components.settings.terminal.search.',
  [
    {
      title: ['auto.components.settings.terminal.search.scrollSpeed.title', 'Scroll Speed'],
      description: [
        'auto.components.settings.terminal.search.scrollSpeed.description',
        'Tune normal terminal scrollback, fast modifier scrolling, and full-screen TUI wheel speed.'
      ],
      keywords: {
        '39ea7c0d28': 'terminal',
        scroll: 'scroll',
        scrolling: 'scrolling',
        speed: 'speed',
        wheel: 'wheel',
        ea364ce6e4: 'mouse',
        trackpad: 'trackpad',
        tui: 'tui'
      }
    },
    getTerminalScrollOnUserInputSearchEntry,
    {
      title: ['ask_before_closing_running_terminals_title', 'Ask Before Closing Running Terminals'],
      description: [
        'ask_before_closing_running_terminals_description',
        'Show a confirmation before closing a terminal that has a running command or agent.'
      ],
      keywords: {
        '10f9fb6fea': 'settings',
        a0c44061ee: 'confirm',
        close_terminal: 'close',
        '39ea7c0d28': 'terminal',
        running: 'running',
        command: 'command',
        agent: 'agent',
        process: 'process',
        prompt: 'prompt',
        stop: 'stop'
      }
    },
    {
      title: ['c6178a2b4d', 'Focus Follows Mouse'],
      description: [
        '17cc3ea102',
        "Hovering a terminal pane activates it without needing to click. Mirrors Ghostty's focus-follows-mouse setting. Selections and window switching stay safe."
      ],
      keywords: {
        f5d1e3d472: 'focus',
        b5116e7b12: 'follows',
        ea364ce6e4: 'mouse',
        d1fa00a9cb: 'hover',
        '846a7a1204': 'pane',
        f036794286: 'active'
      },
      extraKeywords: [
        // Why: product name stays untranslated so search matches "Ghostty".
        'Ghostty',
        'ghostty'
      ]
    },
    getTerminalClipboardSearchEntries
  ]
)
