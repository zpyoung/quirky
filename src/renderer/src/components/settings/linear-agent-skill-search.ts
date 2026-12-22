import { catalog } from './settings-search-catalog'

export const getLinearAgentSkillPaneSearchEntries = catalog(
  'auto.components.settings.linear.agent.skill.search.',
  [
    {
      title: ['title', 'Linear'],
      description: [
        'description',
        'Linear skill status, usage examples, and links to Task Sources setup.'
      ],
      keywords: {
        linear: 'linear',
        tickets: 'tickets',
        issues: 'issues',
        skill: 'skill',
        quirkyLinear: 'quirky-linear'
      }
    }
  ]
)
