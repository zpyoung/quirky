// The execution host's own phone push for hook-reported terminal agents, while no desktop window
// runs on it: an agent that needs input. A finished turn is an update, which never alerts.
//
// WHY ONLY WITHOUT A WINDOW: a window runs its own detection and pushes this host's phones through
// main, as it always has. A host with no window (`quirky serve`, `quirkyd`, a desktop whose window is
// closed) had nobody to make the call, so the phones heard nothing. Here the host makes it with the
// window's own rules, timing and wording; while a window owns the host, it stays silent.
//
// The phone suppresses an alert for what it is showing itself, so the host never guesses who looks.
import type { AgentPaneChange } from '../agent-hooks/agent-transition-detector'
import { buildAgentNotificationId } from '../../shared/agent-notification-id'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import { reserveNotificationCooldown } from '../../shared/notification-burst-cooldown'
import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../shared/notification-settings-types'
import { buildNotificationOptions } from '../ipc/notification-options'
import { permissionIdentityForPane } from '../needs-you/sources/ledger-alert-identity'
import type { MobileNotificationDispatchEvent } from './runtime-mobile-notification-controller'

export type TerminalAgentWorkspaceLabels = { repoLabel?: string; worktreeLabel?: string }

export type TerminalAgentPhonePushDeps = {
  /** A desktop window owns this host and pushes its phones itself. */
  hasWindow: () => boolean
  readNotificationSettings: () => NotificationSettings | undefined
  /** In-memory only, as the window's: the alert must not wait on a lookup. */
  readWorkspaceLabels: (worktreeId: string, paneKey: string) => TerminalAgentWorkspaceLabels
  isWorkspaceMuted: (worktreeId: string) => boolean
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  translate?: (key: string, fallback: string) => string
  dispatch: (event: MobileNotificationDispatchEvent) => void
  /** Not used: with no finish to wait out, nothing here is deferred. */
  setTimer?: (run: () => void, delayMs: number) => { cancel: () => void }
  now: () => number
}

export class TerminalAgentPhonePush {
  // The burst gate the window's fan-out applies, per workspace.
  private readonly recentDispatches = new Map<string, number>()

  constructor(private readonly deps: TerminalAgentPhonePushDeps) {}

  observe(change: AgentPaneChange): void {
    if (change.kind !== 'moved' || change.transition !== 'needs-input') {
      return
    }
    const row = this.deps.readHookRow(change.paneKey)
    // A structured chat's projected row is pushed by the structured lane.
    if (!row || row.structuredHost) {
      return
    }
    this.send(change.paneKey, change.workspace.worktreeId, row)
  }

  private send(paneKey: string, worktreeId: string, row: AgentStatusIpcPayload): void {
    // Decided when the alert would go out: a window that took over by then announces it itself.
    if (this.deps.hasWindow() || this.deps.isWorkspaceMuted(worktreeId)) {
      return
    }
    const settings = this.deps.readNotificationSettings()
    // The window's own fan-out gates the phone on this same preference.
    const desktopAllowed = settings?.enabled !== false
    const now = this.deps.now()
    const burstKey = JSON.stringify([desktopAllowed, row.state, worktreeId])
    if (!reserveNotificationCooldown(this.recentDispatches, burstKey, now)) {
      return
    }
    const identity = permissionIdentityForPane(paneKey)
    this.deps.dispatch({
      ...this.buildEvent(worktreeId, paneKey, row),
      emittedAt: now,
      ...(!desktopAllowed ? { desktopAllowed: false } : {}),
      ...(identity ? { attentionKey: identity.holdKey, needsYouItemId: identity.itemId } : {})
    })
  }

  private buildEvent(
    worktreeId: string,
    paneKey: string,
    row: AgentStatusIpcPayload
  ): MobileNotificationDispatchEvent {
    const request: NotificationDispatchRequest = {
      source: 'agent-task-complete',
      worktreeId,
      paneKey,
      ...this.readLabels(worktreeId, paneKey),
      agentState: row.state,
      ...(row.agentType ? { agentType: row.agentType } : {}),
      ...(row.prompt ? { agentPrompt: row.prompt } : {}),
      ...(row.toolName ? { agentToolName: row.toolName } : {}),
      ...(row.toolInput ? { agentToolInput: row.toolInput } : {}),
      ...(row.lastAssistantMessage ? { agentLastAssistantMessage: row.lastAssistantMessage } : {})
    }
    const { title, body } = buildNotificationOptions(request, this.deps.translate)
    const notificationId = buildAgentNotificationId({
      worktreeId,
      paneKey,
      stateStartedAt: row.stateStartedAt
    })
    return {
      type: 'notification',
      source: 'agent-task-complete',
      title,
      body,
      worktreeId,
      ...(notificationId ? { notificationId } : {}),
      agentState: row.state
    }
  }

  private readLabels(worktreeId: string, paneKey: string): TerminalAgentWorkspaceLabels {
    try {
      return this.deps.readWorkspaceLabels(worktreeId, paneKey)
    } catch {
      // A label is presentation: without one the alert still goes out, worded generically.
      return {}
    }
  }
}
