import { stat } from 'node:fs/promises'
import { getSshFilesystemProvider } from '../../providers/ssh-filesystem-dispatch'
import { WorkerStallWatch } from './worker-stall'
import type { AgentPaneChange } from '../../agent-hooks/agent-transition-detector'
import { agentVerdictDisplayMark } from '../../../shared/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-ipc-payload'
import { hookRowAgentPhase } from '../../../shared/agent-transitions'
import type { RuntimeTerminalRead } from '../../../shared/runtime-types'
import { TerminalAgentTurnNews, type TerminalAgentTurnNewsItem } from '../terminal-agent-turn-news'
import type { OrchestrationDb } from './db'
import { redactWorkerTerminalView } from './worker-terminal-redaction'
import {
  reportWorkerTurnStop,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReason,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

export type TerminalWorkerTurnStopsDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  getHandle: (paneKey: string) => string | null
  getProcessIncarnation: (handle: string) => string | null
  readScreen: (handle: string) => Promise<RuntimeTerminalRead>
  hasApproval?: (paneKey: string, dispatchId: string) => boolean
  isStallBlocked: (paneKey: string, dispatchId: string) => boolean
  readAgentStatus: (handle: string) => Promise<'working' | 'permission' | 'idle' | null>
}

/** Report a terminal worker whose turn ended (or stopped at a prompt) while its Dispatch is open. */
type PreparedStop = TerminalAgentTurnNewsItem & { dispatchId: string | null }

export class TerminalWorkerTurnStops {
  private readonly news: TerminalAgentTurnNews<PreparedStop>
  private readonly stalls: WorkerStallWatch

  constructor(private readonly deps: TerminalWorkerTurnStopsDeps) {
    this.stalls = new WorkerStallWatch(deps)
    this.news = new TerminalAgentTurnNews({
      readHookRow: deps.readHookRow,
      // The Dispatch the stop belongs to is the one active when the stop was seen.
      prepare: (news) => {
        const resolved = this.resolve(news.paneKey)
        return { ...news, dispatchId: resolved && workerTurnStopDispatchId(resolved.target) }
      },
      deliver: (stop) => void this.report(stop),
      setTimer: deps.setTimer,
      // A lead waiting on its own children is not stopped; their all-clear is.
      allClearOnly: true
    })
  }

  observe(change: AgentPaneChange): void {
    this.news.observe(change)
    const phase = change.kind === 'moved' ? change.to : change.phase
    const paneKey = change.paneKey
    this.stalls.observe(
      paneKey,
      phase === 'working' &&
        this.deps.readHookRow(paneKey)?.providerSession?.transcriptPath &&
        this.resolve(paneKey)
        ? () => this.readTranscriptProgress(paneKey)
        : null
    )
  }

  private async readTranscriptProgress(paneKey: string) {
    const row = this.deps.readHookRow(paneKey)
    const path = row?.providerSession?.transcriptPath
    if (!row || !path || hookRowAgentPhase(row) !== 'working' || row.restoredUnconfirmed) {
      return undefined
    }
    const resolved = this.resolve(paneKey)
    const process = resolved && this.deps.getProcessIncarnation(resolved.handle)
    if (!resolved || !process) {
      return undefined
    }
    const dispatchId = workerTurnStopDispatchId(resolved.target)
    if (this.deps.isStallBlocked(paneKey, dispatchId)) {
      return null
    }
    const progress = await (
      row.connectionId
        ? getSshFilesystemProvider(row.connectionId)
            ?.stat(path)
            .then((file) =>
              file.type === 'file' ? `${file.size}:${file.mtimeMs ?? file.mtime}` : null
            )
        : stat(path).then((file) =>
            file.isFile() ? `${file.ino}:${file.size}:${file.mtimeMs}` : null
          )
    )?.catch(() => null)
    const agentStatus = await this.deps.readAgentStatus(resolved.handle)
    const current = this.deps.readHookRow(paneKey)
    const currentTarget = this.resolve(paneKey)
    if (
      agentStatus !== 'working' ||
      this.deps.isStallBlocked(paneKey, dispatchId) ||
      !progress ||
      !current ||
      current.receivedAt !== row.receivedAt ||
      current.providerSession?.id !== row.providerSession?.id ||
      !currentTarget ||
      currentTarget.db !== resolved.db ||
      workerTurnStopDispatchId(currentTarget.target) !== dispatchId ||
      this.deps.getProcessIncarnation(resolved.handle) !== process
    ) {
      return null
    }
    return {
      db: resolved.db,
      target: resolved.target,
      handle: resolved.handle,
      turnKey: `${process}:${row.providerSession?.id}:${row.turnStartedAt ?? row.stateStartedAt}`,
      progress
    }
  }

  private async report(stop: PreparedStop): Promise<void> {
    const stopped = this.stillStopped(stop)
    if (!stopped || (stop.dispatchId && this.deps.hasApproval?.(stop.paneKey, stop.dispatchId))) {
      return
    }
    const reason: WorkerTurnStopReason =
      hookRowAgentPhase(stop.row) === 'needs-you'
        ? 'needs-input'
        : agentVerdictDisplayMark(stop.row) === 'failed'
          ? 'errored'
          : 'finished'
    // A clean finish has the agent's own last words; an error or prompt is on the screen.
    const lastOutput =
      (reason === 'finished' && stop.row.lastAssistantMessage) ||
      (await this.deps
        .readScreen(stopped.handle)
        .then((view) => redactWorkerTerminalView(view).tail.join('\n'))
        .catch(() => undefined))
    // The read awaited: the worker may have resumed, reported, or been handed a new Dispatch since.
    const resolved = this.stillStopped(stop)
    if (!resolved || (stop.dispatchId && this.deps.hasApproval?.(stop.paneKey, stop.dispatchId))) {
      return
    }
    reportWorkerTurnStop(
      resolved.db,
      resolved.target,
      {
        from: resolved.handle,
        stopKey: `${stop.paneKey}:${stop.row.stateStartedAt}`,
        reason,
        lastOutput
      },
      this.deps
    )
  }

  private stillStopped(stop: PreparedStop) {
    const resolved = this.atRest(stop.paneKey, stop.row) ? this.resolve(stop.paneKey) : null
    return resolved && workerTurnStopDispatchId(resolved.target) === stop.dispatchId
      ? resolved
      : null
  }

  /** Still on this stop: a resumed turn, or a lead whose children still work, has not stopped. */
  private atRest(paneKey: string, row: AgentStatusIpcPayload): boolean {
    const current = this.deps.readHookRow(paneKey)
    return (
      current !== null &&
      current.state !== 'working' &&
      current.stateStartedAt === row.stateStartedAt
    )
  }

  private resolve(paneKey: string): {
    db: OrchestrationDb
    handle: string
    target: WorkerTurnStopDispatch
  } | null {
    const db = this.deps.getDb()
    const handle = db ? this.deps.getHandle(paneKey) : null
    if (!db || !handle) {
      return null
    }
    const dispatch = db.getActiveDispatchForTerminal(handle, paneKey)
    if (dispatch) {
      return { db, handle, target: { kind: 'local', dispatch } }
    }
    // A paired server holds its remote workers as attachments; their Dispatch lives at the Run home.
    const attachment = db.findActiveRemoteAttachmentForPane(paneKey)
    return attachment &&
      db.isRemoteAttachmentProcessCurrent({
        dispatchId: attachment.dispatch_id,
        paneKey,
        processIncarnation: this.deps.getProcessIncarnation(handle)
      })
      ? { db, handle, target: { kind: 'remote', attachment } }
      : null
  }
}
