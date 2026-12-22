import { catalog } from '../settings-search-catalog'

export const getForkSessionHandoffSearchEntries = catalog(
  'components.settings.forkSessionHandoff.',
  [
    {
      title: ['searchTitle', 'Session handoff'],
      description: [
        'searchDescription',
        'Create reusable instruction templates for continuing work in a new Agent session.'
      ],
      keywords: {
        keywordHandoff: 'handoff',
        keywordSession: 'session',
        keywordTemplate: 'template',
        keywordReusable: 'reusable',
        keywordPrompt: 'prompt',
        keywordInstructions: 'instructions'
      }
    }
  ]
)
