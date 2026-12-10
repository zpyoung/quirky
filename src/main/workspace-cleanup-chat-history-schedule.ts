import type { Store } from './persistence'
import type {
  WorkspaceCleanupRun,
  WorkspaceCleanupRunTrigger
} from '../shared/workspace-cleanup-run'
import { errorMessage } from '../shared/error-message'
import { deleteChatHistoryOfDeletedWorkspaces } from './workspace-cleanup-chat-history'

// Listing every transcript costs a stat and a cache read per file, so hourly runs sweep chats less often.
const HOURLY_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000
const CHAT_HISTORY_SWEEP_TIMEOUT_MS = 15 * 60_000

/** When a cleanup run also sweeps the chat history of deleted workspaces, and the sweep itself. */
export class ChatHistorySweepSchedule {
  private lastSweptAt = 0

  constructor(
    private readonly store: Store,
    private readonly signal: AbortSignal
  ) {}

  /** Which parts are on, so turning on another part sweeps again even while one already was. */
  enabledParts(): ReadonlySet<'transcripts'> {
    return this.store.getSettings().deleteAgentTranscriptsWithWorkspace === true
      ? new Set(['transcripts'])
      : new Set()
  }

  isDue(trigger: WorkspaceCleanupRunTrigger, now: number): boolean {
    return (
      this.enabledParts().size > 0 &&
      (trigger !== 'hourly' || now - this.lastSweptAt >= HOURLY_SWEEP_INTERVAL_MS)
    )
  }

  /** When an hourly run next sweeps; startup, settings, Run now and the CLI always do. */
  hourlyDueAt(): number {
    return this.lastSweptAt + HOURLY_SWEEP_INTERVAL_MS
  }

  /** A failed sweep leaves its due date unchanged so the next run can retry. */
  async sweepIfDue(
    trigger: WorkspaceCleanupRunTrigger,
    now: number
  ): Promise<Pick<WorkspaceCleanupRun, 'chatHistory' | 'error'>> {
    if (!this.isDue(trigger, now) || this.signal.aborted) {
      return {}
    }
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), CHAT_HISTORY_SWEEP_TIMEOUT_MS)
    try {
      const result = await deleteChatHistoryOfDeletedWorkspaces(
        this.store,
        AbortSignal.any([this.signal, deadline.signal])
      )
      this.lastSweptAt = now
      return { chatHistory: result }
    } catch (error) {
      return this.signal.aborted ? {} : { error: errorMessage(error) }
    } finally {
      clearTimeout(timer)
    }
  }
}
