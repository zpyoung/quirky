import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from './settings-search-keywords'

export const getPeersPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('components.settings.peers.searchTitle', 'Peers'),
    description: translate(
      'components.settings.peers.searchDescription',
      'Saved harness and model pairs a chat can consult or debate with.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.peers.keywordPeer', 'peer'),
      ...translateSearchKeyword('components.settings.peers.keywordConsult', 'consult'),
      ...translateSearchKeyword('components.settings.peers.keywordDebate', 'debate'),
      ...translateSearchKeyword('components.settings.peers.keywordModel', 'model'),
      ...translateSearchKeyword('components.settings.peers.keywordHarness', 'harness'),
      ...translateSearchKeyword('components.settings.peers.keywordRounds', 'rounds'),
      ...translateSearchKeyword('components.settings.peers.keywordSecondOpinion', 'second opinion')
    ]
  }
])
