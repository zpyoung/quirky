import { translateSearchKeyword } from './settings-search-keywords'
import { catalog } from './settings-search-catalog'
import {
  getNestedWorkerDepthDescription,
  getNestedWorkerDepthSearchKeywords,
  getNestedWorkerDepthTitle
} from './nested-worker-depth-copy'
import {
  getWorkerAutoReleaseDescription,
  getWorkerAutoReleaseTitle
} from './worker-auto-release-copy'
import {
  getOrchestrationRunRetentionDescription,
  getOrchestrationRunRetentionSearchKeywords,
  getOrchestrationRunRetentionTitle
} from './orchestration-run-retention-copy'

type OrchestrationPaneSearchOptions = {
  includeLocalRuntimeSettings?: boolean
}

const NESTED_WORKER_DEPTH_SEARCH_ENTRY_ID = 'nested-worker-depth'
const WORKER_AUTO_RELEASE_SEARCH_ENTRY_ID = 'worker-auto-release'
const RUN_RETENTION_SEARCH_ENTRY_ID = 'run-retention'
// All live in the desktop's own settings store, so a paired web client hides them.
const LOCAL_RUNTIME_SEARCH_ENTRY_IDS: ReadonlySet<string> = new Set([
  NESTED_WORKER_DEPTH_SEARCH_ENTRY_ID,
  WORKER_AUTO_RELEASE_SEARCH_ENTRY_ID,
  RUN_RETENTION_SEARCH_ENTRY_ID
])

const getAllOrchestrationPaneSearchEntries = catalog(
  'auto.components.settings.orchestration.search.',
  [
    {
      title: ['c34045764e', 'Agent Orchestration'],
      description: [
        'e05ff36753',
        'Coordinate multiple coding agents via messaging, task DAGs, dispatch, and decision gates.'
      ],
      keywords: {
        a7f76b4ca7: 'orchestration',
        d86705ba77: 'multi-agent',
        '13ba5c6cbd': 'agents',
        '91fc8ab7e5': 'coordination',
        '9a5ebdca31': 'messaging',
        eee028ae14: 'dispatch',
        '7ad948b714': 'task',
        ca54c69806: 'DAG',
        '741dfc03fa': 'worker',
        '21c28ccdf7': 'coordinator',
        '32c5098e7b': 'claude',
        f278fd04db: 'codex',
        '08c65b12a2': 'examples',
        c766a01978: 'handoff',
        f5d39af41e: 'child agents'
      }
    },
    () => ({
      id: NESTED_WORKER_DEPTH_SEARCH_ENTRY_ID,
      title: getNestedWorkerDepthTitle(),
      description: getNestedWorkerDepthDescription(),
      keywords: getNestedWorkerDepthSearchKeywords()
    }),
    () => ({
      id: WORKER_AUTO_RELEASE_SEARCH_ENTRY_ID,
      title: getWorkerAutoReleaseTitle(),
      description: getWorkerAutoReleaseDescription(),
      keywords: translateSearchKeyword(
        'auto.components.settings.orchestration.search.741dfc03fa',
        'worker'
      )
    }),
    () => ({
      id: RUN_RETENTION_SEARCH_ENTRY_ID,
      title: getOrchestrationRunRetentionTitle(),
      description: getOrchestrationRunRetentionDescription(),
      keywords: getOrchestrationRunRetentionSearchKeywords()
    })
  ]
)

export function getOrchestrationPaneSearchEntries({
  includeLocalRuntimeSettings = true
}: OrchestrationPaneSearchOptions = {}) {
  const entries = getAllOrchestrationPaneSearchEntries()
  return includeLocalRuntimeSettings
    ? entries
    : entries.filter((entry) => !entry.id || !LOCAL_RUNTIME_SEARCH_ENTRY_IDS.has(entry.id))
}
