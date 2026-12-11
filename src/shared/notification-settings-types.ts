import type { StructuredAttentionRead, StructuredAttentionOrigin } from './agent-session-attention'
import type { AgentStatusState, AgentType } from './agent-status-types'
import type { AgentTurnOutcome } from './agent-turn-outcome'
import type { NotificationSourceId } from './notification-source'

export type NotificationSettings = {
  enabled: boolean
  /** Ignored: a finished agent is an update and no longer notifies. Kept so saved settings still parse. */
  agentTaskComplete?: boolean
  /** Ignored: a terminal bell is an update and no longer notifies. Kept so saved settings still parse. */
  terminalBell?: boolean
  suppressWhenFocused: boolean
  customSoundId:
    | 'system'
    | 'none'
    | 'two-tone'
    | 'bong'
    | 'thump'
    | 'blip'
    | 'sonar'
    | 'blop'
    | 'ding'
    | 'clack'
    | 'beep'
    | 'custom'
  customSoundPath: string | null
  customSoundVolume: number
  /** Desktop opt-outs stored only on this client, per configured source and work reached through it; new sources notify. */
  mutedNotificationSourceIds: NotificationSourceId[]
  /** Off silences every notification from a workspace the sidebar's Filters switches hide. Local only. */
  notifyHiddenWorkspaces: boolean
}

export function usesCustomNotificationSound(soundId: string | null | undefined): boolean {
  return !!soundId && soundId !== 'system' && soundId !== 'none'
}

export type NotificationEventSource =
  | 'agent-task-complete'
  | 'terminal-bell'
  | 'pending-ask'
  | 'workstream-milestone'
  | 'workstream-decisions'
  | 'avatar'
  /** A blocking Needs you item with no alert path of its own. */
  | 'needs-you'
  | 'test'

export type StructuredNotificationRead = StructuredAttentionRead & {
  paneKey: string
}

export type NotificationDispatchRequest = {
  source: NotificationEventSource
  /** The avatar hold's key for this news; while the hold keeps it for the avatar, dispatch skips it. */
  holdKey?: string
  notificationId?: string
  /** Why: useful for fast native failures, but macOS can still drop notifications after 'show'. */
  requireDisplayConfirmation?: boolean
  worktreeId?: string
  /** The workstream whose dashboard a tap opens on a phone that advertises `workstream-liaison.v1`. */
  workstreamId?: string
  /** Configured notification source; independent of physical execution location. */
  notificationSourceId?: NotificationSourceId
  /** The server the workspace runs on, so a paired phone opens it there; absent for this desktop's own work. */
  executionHost?: `runtime:${string}`
  /** Stable `${tabId}:${leafId}` terminal pane key for click-to-focus routing. */
  paneKey?: string
  repoLabel?: string
  worktreeLabel?: string
  /** Legacy senders may still provide this; project labels are now always shown. */
  hasMultipleActiveRepos?: boolean
  terminalTitle?: string
  isActiveWorktree?: boolean
  agentType?: AgentType
  /** The agent is a structured chat, worded as Chat with `agentType` as its engine. */
  chatProvider?: true
  model?: string
  agentState?: AgentStatusState
  agentPrompt?: string
  agentToolName?: string
  agentToolInput?: string
  agentLastAssistantMessage?: string
  /** The verdict on the turn this notification reports, which picks its wording. */
  agentTurnOutcome?: AgentTurnOutcome
  /** Read only for sources 'pending-ask', 'workstream-milestone', 'workstream-decisions', 'avatar' and 'needs-you', whose
   *  text is built by their sender. Every other source must leave these unset: it builds its own
   *  title/body in buildNotificationOptions, which does not read these fields at all. */
  title?: string
  body?: string
  /**
   * Which lane raised this, so the click handler knows how to reveal the subject. Absent means the
   * terminal lane, which is every sender that predates structured chat.
   */
  surface?: 'terminal' | 'agent-session'
  /** The news's own identity, set only by a producer that announces each one once. Delivery dedupes
   *  on it instead of the per-workspace burst window, which would drop distinct news. */
  attentionKey?: string
  /** The Needs you item this alert is about; delivery fills it in, and the phone push carries it so
   *  the phone can open that item. */
  needsYouItemId?: string
  structuredOrigin?: StructuredAttentionOrigin
  /** The execution host already pushed this to its paired phones, so main must not fan it out again. */
  mobileDeliveredByHost?: boolean
}

export type NotificationDispatchResult = {
  delivered: boolean
  /** Why delivery was skipped (set when delivered is false); 'blocked-by-system' = macOS would silently swallow it. */
  reason?:
    | 'disabled'
    | 'source-disabled'
    | 'host-muted'
    | 'suppressed-focus'
    | 'cooldown'
    | 'not-supported'
    | 'not-displayed'
    | 'blocked-by-system'
    | 'invalid-request'
    | 'held-by-avatar'
}

export type NotificationDismissResult = {
  dismissed: number
}

export type NotificationSoundResult = {
  played: boolean
  reason?:
    | 'missing-path'
    | 'invalid-path'
    | 'unsupported-type'
    | 'too-large'
    | 'read-failed'
    | 'playback-failed'
    | 'deduped'
    | 'focus-active'
}

export type NotificationSoundDataResult =
  | {
      ok: true
      data: Uint8Array
      mimeType: string
      path: string
    }
  | {
      ok: false
      reason: Exclude<NotificationSoundResult['reason'], 'playback-failed' | 'focus-active'>
    }

export type NotificationSoundPathResult =
  | { ok: true; path: string }
  | {
      ok: false
      reason: 'missing-path' | 'invalid-path' | 'unsupported-type' | 'focus-active'
    }

export type NotificationPermissionStatusResult = {
  supported: boolean
  platform: NodeJS.Platform
  requested: boolean
}

/** macOS notification permission outcome: authoritative native UNUserNotificationCenter readout, else a weaker
 *  delivery-probe fallback; 'awaiting-decision' = permission dialog unanswered. */
export type NotificationDeliveryProbeResult = {
  state: 'delivered' | 'blocked' | 'awaiting-decision' | 'unsupported'
  /** True when the state comes from the native authorization readout (vs. the delivery-probe fallback). */
  authoritative: boolean
}
