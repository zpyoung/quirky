import { translate } from '@/i18n/i18n'
import { searchKeywords } from './settings-search-keywords'

export function getOrchestrationRunRetentionTitle(): string {
  return translate(
    'auto.components.settings.OrchestrationPane.runRetentionTitle',
    'Clear finished orchestration history'
  )
}

export function getOrchestrationRunRetentionDescription(): string {
  return translate(
    'auto.components.settings.OrchestrationPane.runRetentionDescription',
    'Deletes a finished Run, with its messages and worker records, a day after its last activity, so the orchestration database stays small. Runs a workstream owns and Runs an open terminal still uses are kept. Turn this off to keep every Run.'
  )
}

export function getOrchestrationRunRetentionSearchKeywords(): string[] {
  return searchKeywords([
    {
      key: 'auto.components.settings.OrchestrationPane.runRetentionKeywordHistory',
      fallback: 'history'
    },
    {
      key: 'auto.components.settings.OrchestrationPane.runRetentionKeywordDatabase',
      fallback: 'database'
    },
    {
      key: 'auto.components.settings.OrchestrationPane.runRetentionKeywordCleanup',
      fallback: 'cleanup'
    }
  ])
}
