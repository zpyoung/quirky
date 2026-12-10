import { dirname, join } from 'node:path'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { splitHermesStateDbPath } from '../../shared/hermes-state-db-path'
import { admitTranscriptPath } from '../native-chat/transcript-path-admission'
import {
  absoluteConversationStore,
  type StructuredAgentTranscriptImport
} from '../native-chat/structured-agent-cli-conversations'
import { hasHermesSessionViaWorker } from '../ai-vault/session-scanner-opencode-sqlite-worker-spawn'
import {
  hermesActiveHome,
  hermesHistoryHomes,
  hermesProfileRoot,
  isHermesStateFile
} from './hermes-chat-profile'

export const HERMES_TRANSCRIPT_IMPORT: StructuredAgentTranscriptImport = {
  requireUniqueMatch: true,
  conversationStore: ({ accountHome }) =>
    isLegacyAgentSessionAccountHome(accountHome)
      ? absoluteConversationStore(join(accountHome.path, 'state.db'))
      : null,
  admitTranscriptPath: async ({ store, transcriptPath }) => {
    const root = dirname(store)
    const [expected, actual] = await Promise.all([
      admitTranscriptPath(root, store),
      admitTranscriptPath(root, splitHermesStateDbPath(transcriptPath)?.dbPath ?? transcriptPath)
    ])
    return expected?.relativePath === 'state.db' && expected.path === actual?.path
      ? actual.path
      : null
  },
  accountHomeCandidates: async ({ selectedAccountHome }) => {
    if (!isLegacyAgentSessionAccountHome(selectedAccountHome)) {
      return []
    }
    const root = hermesProfileRoot(selectedAccountHome.path)
    const rootRuns = (await hermesActiveHome(root)) === root
    const homes = await hermesHistoryHomes(root)
    return homes
      .filter((path) => path !== root || rootRuns)
      .map((path) => ({ variable: selectedAccountHome.variable, path }))
  },
  findTranscript: async ({ store, providerSessionId }) => {
    if (!(await isHermesStateFile(store))) {
      return null
    }
    const admitted = await admitTranscriptPath(dirname(store), store)
    return admitted?.relativePath === 'state.db' &&
      (await hasHermesSessionViaWorker({ dbPath: admitted.path, sessionId: providerSessionId }))
      ? admitted.path
      : null
  }
}
