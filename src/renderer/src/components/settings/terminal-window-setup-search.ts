import { catalog } from './settings-search-catalog'

export const getManageSessionsSearchEntries = catalog('auto.components.settings.terminal.search.', [
  {
    title: ['6f5d486a68', 'Manage Sessions'],
    description: [
      'f72abc493c',
      'Recover from frozen terminals by killing sessions, clearing saved scrollback, or restarting the daemon.'
    ],
    keywords: {
      f35400f7e8: 'daemon',
      '9f2dda133c': 'pty',
      d802a578bf: 'sessions',
      a8d2784214: 'manage',
      a3e5297c10: 'kill',
      '920573d65b': 'kill all',
      '456da64d4d': 'clear',
      '3982d88725': 'history',
      cde233f5da: 'scrollback',
      '6892fb1019': 'restart',
      f66a7cf715: 'terminal',
      '0a05629060': 'recover',
      '88561b3499': 'frozen',
      d4daf4f612: 'unfreeze'
    }
  }
])

export const getTerminalWindowSearchEntries = catalog('auto.components.settings.terminal.search.', [
  {
    title: ['b36fd2416d', 'Background Opacity'],
    description: ['4c643695aa', 'Controls the transparency of the terminal background.'],
    keywords: {
      '46d99ef4bb': 'opacity',
      '4f7f8f28ca': 'transparency',
      f6dd9ff606: 'background',
      '7db59c4738': 'alpha'
    }
  },
  {
    title: ['72d0482137', 'Window Blur'],
    description: ['bc2054657a', 'Apply background blur to the terminal window. Requires restart.'],
    keywords: {
      '0838b3717b': 'window',
      '71eb45e293': 'blur',
      f6dd9ff606: 'background',
      '4f7f8f28ca': 'transparency',
      '6c2f9f05c8': 'vibrancy'
    }
  },
  {
    title: ['b4f182f24d', 'Horizontal Padding'],
    description: ['75691e4911', 'Horizontal padding around the terminal grid in pixels.'],
    keywords: {
      e8baf0d12c: 'padding',
      '54a9b3725b': 'horizontal',
      b2f52cb96c: 'spacing',
      f25d948664: 'margin'
    }
  },
  {
    title: ['692c4ad032', 'Vertical Padding'],
    description: ['4655567c37', 'Vertical padding around the terminal grid in pixels.'],
    keywords: {
      e8baf0d12c: 'padding',
      '18ce996647': 'vertical',
      b2f52cb96c: 'spacing',
      f25d948664: 'margin'
    }
  },
  {
    title: ['d1fe5f99ff', 'Hide Mouse While Typing'],
    description: ['77201c0bb2', 'Hide the mouse cursor when typing in the terminal.'],
    keywords: {
      ea364ce6e4: 'mouse',
      ee611ae238: 'hide',
      '34fe1af39d': 'typing',
      '6eaf7ee0e4': 'cursor'
    }
  },
  {
    title: ['aed2a4b4eb', 'Color Overrides'],
    description: ['3023e01415', 'Override individual terminal colors.'],
    keywords: {
      '674b7c8436': 'color',
      d8bd6182b8: 'override',
      '11fd3fbcf2': 'ansi',
      '4ba8623632': 'palette',
      '0ce176909a': 'theme'
    }
  }
])
