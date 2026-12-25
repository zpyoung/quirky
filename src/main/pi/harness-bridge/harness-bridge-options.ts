import type { HarnessModuleSettings } from '../../../shared/harness-bridge/card-mode'
import type {
  HarnessBridgeRefusal,
  HarnessBridgeScope
} from '../../../shared/harness-bridge/harness-bridge-frames'
import type { ChatReports } from '../../native-chat/agent-session-wire/structured-agent-session-view-publishing'
import type { ChatCheckPlan } from '../../native-chat/check-plan/host-check-plan'
import type { ChatKnowledge } from '../../native-chat/project-knowledge/host-project-knowledge'
import type { ChatCapabilities } from './chat-capabilities'
import type { HarnessBridgeRecords } from './harness-bridge-records'
import type { HostHarnessModule, RunBoundary } from './host-module'

/** What one chat gives its bridge, and what the bridge tells it. */
export type HarnessBridgeOptions = {
  scope: HarnessBridgeScope
  /** The modules that may act now; read for every message, so one turned off stops at once. */
  enabled: () => ReadonlySet<string>
  /** How they are set now, read as often. */
  settings?: () => HarnessModuleSettings
  modules: readonly HostHarnessModule[]
  records: HarnessBridgeRecords
  checks?: () => ChatCheckPlan | null
  runBoundary?: () => Promise<RunBoundary>
  knowledge?: () => ChatKnowledge | null
  capabilities?: ChatCapabilities
  /** Read for every call: the host can come later than its first chat. */
  views?: () => ChatReports | null
  /** Whether the file Pi just loaded, or loaded again, still holds the approved code. */
  verifyExtension: () => boolean
  /** `reason` is Pi's own: `startup`, `reload` and so on. */
  onConnected?: (reason: string) => void
  onRefused: (reason: HarnessBridgeRefusal) => void
  /** The extension stayed away, or left and did not come back. */
  onAbsent: () => void
  /** How many of a module's commands nobody has confirmed, whenever that changes. */
  onUnconfirmed: (module: string, waiting: number) => void
  onCommandRefused: (module: string, code: string) => void
  onNote?: (module: string, text: string | null, how?: 'correct') => void
  log: (message: string, error?: unknown) => void
  commandDeadlineMs?: number
  connectDeadlineMs?: number
}
