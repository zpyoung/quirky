import { catalog } from './settings-search-catalog'

export const getPeersPaneSearchEntries = catalog('components.settings.peers.', [
  {
    title: ['searchTitle', 'Peers'],
    description: [
      'searchDescription',
      'Saved harness and model pairs a chat can consult or debate with.'
    ],
    keywords: {
      keywordPeer: 'peer',
      keywordConsult: 'consult',
      keywordDebate: 'debate',
      keywordModel: 'model',
      keywordHarness: 'harness',
      keywordRounds: 'rounds',
      keywordRouting: 'routing',
      keywordDelegation: 'delegation',
      keywordShadow: 'shadow',
      keywordFallback: 'fallback',
      keywordSecondOpinion: 'second opinion'
    }
  },
  {
    // Own title, so search dedupe by title keeps this entry beside the pane entry above:
    // the pane entry carries no keywords, so routing terms could never surface this pane.
    title: ['searchRoutingTitle', 'Delegated model routing'],
    description: [
      'searchRoutingDescription',
      'Route delegated tasks by role and budget, with shadow retention suggestions.'
    ],
    keywords: {
      keywordRouting: 'routing',
      keywordDelegation: 'delegation',
      keywordShadow: 'shadow',
      keywordFallback: 'fallback'
    }
  }
])
