import type { SettingsSearchEntry } from './settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { catalogEntry } from './settings-search-catalog'
import { getNewWorktreeCardStyleSearchEntry } from './new-worktree-card-style-search-entry'
import { getTerminalDockExperimentalSearchEntry } from './fork-terminal-dock/terminal-dock-experimental-search-entry'
import { getEphemeralVmsSearchEntry } from './ephemeral-vms-search'

export const getExperimentalPaneSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    catalogEntry('auto.components.settings.experimental.search.', {
      title: ['87d99e634b', 'Pet'],
      description: ['6b5a56ac35', 'Floating animated pet in the bottom-right corner.'],
      keywords: {
        '0d24759f14': 'experimental',
        '051203d37c': 'pet',
        b54cea709b: 'sidekick',
        '2a33975d72': 'mascot',
        '9f5609bfb8': 'overlay',
        '65df471ab2': 'animated',
        '791fefc0b0': 'corner',
        '9af7a518db': 'character'
      }
    }),
    getTerminalDockExperimentalSearchEntry(),
    catalogEntry('auto.components.settings.experimental.search.agentDashboard.', {
      title: ['title', 'Agent Dashboard'],
      description: [
        'description',
        'Kanban board for monitoring agents across worktrees, in-window or as a pop-out.'
      ],
      keywords: {
        'auto.components.settings.experimental.search.0d24759f14': 'experimental',
        agent: 'agent',
        dashboard: 'dashboard',
        kanban: 'kanban',
        popout: 'pop-out',
        board: 'board',
        inWindow: 'in-window',
        worktrees: 'worktrees'
      }
    }),
    catalogEntry('auto.components.settings.experimental.search.', {
      title: ['9e4ddf776d', 'Terminal attention'],
      description: [
        '11877246fc',
        'Persistent pane highlight for terminal bell and agent-completion events.'
      ],
      keywords: {
        '0d24759f14': 'experimental',
        '9bb3bd5098': 'terminal',
        '01567f19ca': 'attention',
        '268e99d957': 'highlight',
        edc49480a1: 'pane',
        '8facf10138': 'bell',
        '7695fd30e9': 'notification',
        '5f067ba0f9': 'agent',
        f10d307468: 'completion',
        '7b79081695': 'unread'
      }
    }),
    catalogEntry('auto.components.settings.experimental.search.agentHibernation.', {
      title: ['title', 'Agent sleep'],
      description: [
        'description',
        'Stops idle background agent terminals after the configured idle window and resumes supported sessions when opened again. Agent sleep preserves launch options for agents started by Quirky; manually started agents may resume with current Quirky defaults.'
      ],
      keywords: {
        'auto.components.settings.experimental.search.0d24759f14': 'experimental',
        agent: 'agent',
        agents: 'agents',
        sleep: 'sleep',
        minutes: 'minutes',
        terminal: 'terminal'
      }
    }),
    getNewWorktreeCardStyleSearchEntry(),
    getEphemeralVmsSearchEntry()
  ]
)

// Why: title-keyed lookup avoids a fragile numeric-index invariant — the array
// shape can change without breaking consumers, and a typo/rename throws loudly
// instead of silently matching the wrong (or empty) entry.
function findEntry(title: string): SettingsSearchEntry {
  const entry = getExperimentalPaneSearchEntries().find((e) => e.title === title)
  if (!entry) {
    throw new Error(`Missing experimental-pane search entry: "${title}"`)
  }
  return entry
}

export function getExperimentalSearchEntry() {
  return {
    pet: findEntry(translate('auto.components.settings.experimental.search.87d99e634b', 'Pet')),
    terminalDock: findEntry(
      translate('auto.components.settings.experimental.search.terminalDock.title', 'Terminal dock')
    ),
    agentDashboard: findEntry(
      translate(
        'auto.components.settings.experimental.search.agentDashboard.title',
        'Agent Dashboard'
      )
    ),
    terminalAttention: findEntry(
      translate('auto.components.settings.experimental.search.9e4ddf776d', 'Terminal attention')
    ),
    agentHibernation: findEntry(
      translate(
        'auto.components.settings.experimental.search.agentHibernation.title',
        'Agent sleep'
      )
    ),
    newWorktreeCardStyle: findEntry(
      translate(
        'auto.components.settings.experimental.search.newWorktreeCardStyle.title',
        'New card style'
      )
    ),
    ephemeralVms: findEntry(
      translate('auto.components.settings.ephemeralVms.search.cloudVmTitle', 'Cloud VM')
    )
  } as const
}
