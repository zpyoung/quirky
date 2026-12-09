/**
 * Desktop delivery policy for dispatched notifications.
 *
 * Lifted out of the `notifications:dispatch` IPC closure so the ordering that matters —
 * tray attention before the gates, mobile fan-out before the desktop early returns — is
 * expressed once against injected collaborators instead of ambient Electron singletons.
 */
import type { BrowserWindow } from 'electron'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationSettings
} from '../../shared/notification-settings-types'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { buildNotificationOptions } from '../ipc/notification-options'
import { translateMain } from '../i18n/main-i18n'
import { reserveNotificationCooldown } from '../../shared/notification-burst-cooldown'
import { isWorkspaceQuiet } from '../runtime/workspace-notification-mute'
import { getAvatarHold } from '../avatar/avatar-hold'
import { ledgerIdentityForAlert } from '../needs-you/sources/ledger-alert-identity'

export type NotificationDeliveryDependencies = {
  readNotificationSettings: () => NotificationSettings
  /** The window the user would see the banner on, or null when none is open. */
  findActiveWindow: () => BrowserWindow | null
  isWindowVisible: (window: BrowserWindow | null) => boolean
  isNotificationSupported: () => boolean
  /** Null when no runtime is paired, so mobile fan-out is skipped entirely. */
  dispatchMobileNotification: QuirkyRuntimeService['dispatchMobileNotification'] | null
  readAuthorizationStatus: () => Promise<
    'authorized' | 'denied' | 'not-determined' | 'unknown' | null
  >
  recordDeliveryOutcome: (outcome: 'delivered' | 'failed') => void
  /** The user muted this workspace's notifications; unread state still updates. */
  isWorkspaceMutedByUser?: (worktreeId: string) => boolean
  deliverNative: (
    request: NotificationDispatchRequest,
    options: ReturnType<typeof buildNotificationOptions>,
    settings: NotificationSettings
  ) => NotificationDispatchResult | Promise<NotificationDispatchResult>
  platform: NodeJS.Platform
  now: () => number
  /** Told once per path that actually announced the request: a desktop banner shown, or a mobile alert sent. */
  recordAnnounced?: (request: NotificationDispatchRequest) => void
}

export type NotificationDeliveryService = {
  dispatch: (
    request: NotificationDispatchRequest
  ) => NotificationDispatchResult | Promise<NotificationDispatchResult>
}

let activeDeliveryService: NotificationDeliveryService | null = null

/** The service the window's `notifications:dispatch` runs through, for main-side senders. */
export function getActiveNotificationDeliveryService(): NotificationDeliveryService | null {
  return activeDeliveryService
}

// a quiet workspace's agents report through their owner, so their own alerts stay silent
function isQuietAgentAlert(request: NotificationDispatchRequest): boolean {
  return (
    (request.source === 'agent-task-complete' || request.source === 'terminal-bell') &&
    request.worktreeId !== undefined &&
    isWorkspaceQuiet(request.worktreeId)
  )
}

/**
 * Updates never alert: an agent that finished and a terminal bell are listed in Needs you instead.
 * An agent that is blocked or waiting is a permission prompt or a question, which does alert.
 */
function isSilentUpdate(request: NotificationDispatchRequest): boolean {
  if (request.source === 'terminal-bell') {
    return true
  }
  return (
    request.source === 'agent-task-complete' &&
    request.agentState !== 'blocked' &&
    request.agentState !== 'waiting'
  )
}

// the phone's push contract has no milestone, decision, avatar or ledger source; a plugin-style alert is its closest fit
function mobileSourceFor(
  source: NotificationDispatchRequest['source']
):
  | Exclude<
      NotificationDispatchRequest['source'],
      'workstream-milestone' | 'workstream-decisions' | 'avatar' | 'needs-you'
    >
  | 'plugin' {
  return source === 'workstream-milestone' ||
    source === 'workstream-decisions' ||
    source === 'avatar' ||
    source === 'needs-you'
    ? 'plugin'
    : source
}

export function createNotificationDeliveryService(
  deps: NotificationDeliveryDependencies
): NotificationDeliveryService {
  const recentDesktopNotifications = new Map<string, number>()
  const recentMobileNotifications = new Map<string, number>()

  // Keyed news is announced once by its producer, so only its own repeat may collapse it.
  const dedupeKeyFor = (request: NotificationDispatchRequest): string =>
    request.attentionKey ?? request.worktreeId ?? request.worktreeLabel ?? 'global'

  const deliverNativeAndRecord = (
    request: NotificationDispatchRequest,
    options: ReturnType<typeof buildNotificationOptions>,
    settings: NotificationSettings
  ): NotificationDispatchResult | Promise<NotificationDispatchResult> => {
    const recordIfDelivered = (result: NotificationDispatchResult): NotificationDispatchResult => {
      if (result.delivered) {
        deps.recordAnnounced?.(request)
      }
      return result
    }
    const result = deps.deliverNative(request, options, settings)
    return result instanceof Promise ? result.then(recordIfDelivered) : recordIfDelivered(result)
  }

  const service: NotificationDeliveryService = {
    dispatch: (incoming) => {
      if (isSilentUpdate(incoming)) {
        return { delivered: false, reason: 'source-disabled' }
      }
      // a blocking item alerts once, whichever surface raises it, so its hold key is the alert's identity
      const identity = ledgerIdentityForAlert(incoming)
      const request: NotificationDispatchRequest = identity
        ? {
            ...incoming,
            holdKey: incoming.holdKey ?? identity.holdKey,
            attentionKey: identity.holdKey,
            needsYouItemId: identity.itemId
          }
        : incoming
      if (request.holdKey !== undefined && getAvatarHold()?.isHeld(request.holdKey)) {
        console.info('[notifications] held-by-avatar', request.holdKey)
        return { delivered: false, reason: 'held-by-avatar' }
      }
      if (isQuietAgentAlert(request)) {
        return { delivered: false, reason: 'host-muted' }
      }
      if (
        request.source !== 'test' &&
        request.worktreeId !== undefined &&
        deps.isWorkspaceMutedByUser?.(request.worktreeId)
      ) {
        return { delivered: false, reason: 'host-muted' }
      }

      const settings = deps.readNotificationSettings()
      const hostMuted =
        request.notificationSourceId !== undefined &&
        settings.mutedNotificationSourceIds.includes(request.notificationSourceId)
      // Machine mutes leave mobile eligibility and its cooldown unchanged.
      const desktopAllowed = settings.enabled

      // pending-ask text already ran through translate() in the renderer; skip rebuilding it here
      const notificationOptions =
        (request.source === 'pending-ask' ||
          request.source === 'workstream-milestone' ||
          request.source === 'workstream-decisions' ||
          request.source === 'avatar' ||
          request.source === 'needs-you') &&
        request.title &&
        request.body
          ? { title: request.title, body: request.body }
          : buildNotificationOptions(request, translateMain)

      // Why: desktop focus only means this computer sees the worktree; the paired phone may still need the alert.
      // The execution host pushed its own phones and retires them itself on acknowledgement.
      if (
        !request.mobileDeliveredByHost &&
        deps.dispatchMobileNotification &&
        request.source !== 'test'
      ) {
        if (
          reserveNotificationCooldown(
            recentMobileNotifications,
            JSON.stringify([
              desktopAllowed,
              request.source,
              request.agentState,
              dedupeKeyFor(request)
            ]),
            deps.now()
          )
        ) {
          deps.dispatchMobileNotification({
            type: 'notification',
            emittedAt: deps.now(),
            source: mobileSourceFor(request.source),
            ...(!desktopAllowed ? { desktopAllowed: false } : {}),
            title: notificationOptions.title,
            body: notificationOptions.body,
            worktreeId: request.worktreeId,
            ...(request.workstreamId ? { workstreamId: request.workstreamId } : {}),
            ...(request.executionHost ? { executionHost: request.executionHost } : {}),
            ...(request.notificationId ? { notificationId: request.notificationId } : {}),
            // Why: background push needs the agent's real state to pick "needs input"
            // vs "finished" — and to stay silent while the agent is still working.
            ...(request.agentState ? { agentState: request.agentState } : {}),
            ...(request.attentionKey ? { attentionKey: request.attentionKey } : {}),
            ...(request.needsYouItemId ? { needsYouItemId: request.needsYouItemId } : {}),
            ...(request.structuredOrigin ? { structuredOrigin: request.structuredOrigin } : {})
          })
          deps.recordAnnounced?.(request)
        }
      }

      if (!desktopAllowed || hostMuted) {
        return {
          delivered: false,
          reason: !settings.enabled ? 'disabled' : 'host-muted'
        }
      }

      const browserWindow = deps.findActiveWindow()
      if (
        settings.suppressWhenFocused &&
        request.isActiveWorktree &&
        browserWindow &&
        browserWindow.isFocused()
      ) {
        return { delivered: false, reason: 'suppressed-focus' }
      }

      // Why: the Settings test button is an explicit, often-repeated user action, so it bypasses burst dedupe.
      if (request.source !== 'test') {
        // Dedupe by the alert's own key, else by worktree, so a burst from one workspace surfaces once.
        if (
          !reserveNotificationCooldown(
            recentDesktopNotifications,
            dedupeKeyFor(request),
            deps.now()
          )
        ) {
          return { delivered: false, reason: 'cooldown' }
        }
      }

      if (!deps.isNotificationSupported()) {
        return { delivered: false, reason: 'not-supported' }
      }

      if (deps.platform !== 'darwin') {
        return deliverNativeAndRecord(request, notificationOptions, settings)
      }
      // Why: macOS silently swallows notifications while permission is denied/undecided (verified macOS 26); skip so the renderer can show a fallback.
      return deps.readAuthorizationStatus().then((authorization) => {
        if (authorization === 'denied' || authorization === 'not-determined') {
          deps.recordDeliveryOutcome('failed')
          return { delivered: false, reason: 'blocked-by-system' }
        }
        return deliverNativeAndRecord(request, notificationOptions, settings)
      })
    }
  }
  activeDeliveryService = service
  return service
}
