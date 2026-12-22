import type { SettingsSearchEntry } from '../settings-search'
import { catalogEntry } from '../settings-search-catalog'

export function getTerminalDockExperimentalSearchEntry(): SettingsSearchEntry {
  return catalogEntry('auto.components.settings.experimental.search.terminalDock.', {
    title: ['title', 'Terminal dock'],
    description: [
      'description',
      'Composer docked beneath a terminal pane for supported coding-agent sessions.'
    ],
    keywords: {
      'auto.components.settings.experimental.search.0d24759f14': 'experimental',
      terminal: 'terminal',
      dock: 'dock',
      composer: 'composer',
      compose: 'compose',
      prompt: 'prompt',
      agent: 'agent',
      cli: 'cli'
    }
  })
}
