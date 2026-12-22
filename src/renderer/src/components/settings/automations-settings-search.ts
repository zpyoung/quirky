import { catalog } from './settings-search-catalog'

export const getAutomationsSettingsSearchEntries = catalog(
  'auto.components.settings.automations.',
  [
    {
      title: ['showButton', 'Show Automations Button'],
      description: ['showButtonDescription', 'Show the Automations shortcut in the sidebar.'],
      keywords: {
        keywordAutomations: 'automations',
        keywordSchedule: 'schedule',
        keywordAgent: 'agent',
        keywordRuns: 'runs'
      }
    }
  ]
)
