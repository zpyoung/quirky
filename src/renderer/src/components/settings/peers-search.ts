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
      keywordSecondOpinion: 'second opinion'
    }
  }
])
