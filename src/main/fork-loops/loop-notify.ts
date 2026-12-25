import * as electron from 'electron'
import type { LoopState } from '../../shared/fork-loops/loop-types'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { offerToAvatar } from '../avatar/avatar-offer'
import { loopHoldKey, loopOfferInput } from '../avatar/avatar-offer-inputs'
import { deliverNativeNotification } from '../ipc/native-notification-delivery'
import type { Store } from '../persistence'

export type LoopNotifyEvent = 'completed' | 'paused' | 'needs-you' | 'cap-reached'

export type LoopNotifySubject = {
  id: string
  name: string
  worktreeId: string
  paneKey?: string | null
  waitsForDecision?: boolean
}

const EVENT_TITLES: Record<LoopNotifyEvent, string> = {
  completed: 'Loop completed',
  paused: 'Loop paused',
  'needs-you': 'Loop needs you',
  'cap-reached': 'Loop reached its cap'
}

export function buildLoopNotification(
  loop: LoopNotifySubject,
  event: LoopNotifyEvent,
  detail?: string
): { title: string; body: string; notificationId: string } {
  return {
    title: EVENT_TITLES[event],
    body: detail ? `${loop.name}: ${detail}` : loop.name,
    notificationId: `loop:${loop.id}:${event}`
  }
}

/**
 * Fire-and-forget native notification, skipped when the user has notifications off. The event is
 * offered to this host's ledger first, and a held one is not notified. A loop that completed is an
 * update: it is recorded and never notified.
 */
export function notifyLoop(
  store: Pick<Store, 'getSettings'>,
  loop: LoopNotifySubject,
  event: LoopNotifyEvent,
  detail?: string
): void {
  const { title, body, notificationId } = buildLoopNotification(loop, event, detail)
  // a click opens a worktree by its repository; only its pane leads back to a folder workspace
  const isFolder = parseWorkspaceKey(loop.worktreeId)?.type === 'folder'
  const args: NotificationDispatchRequest = {
    source: 'agent-task-complete',
    notificationId,
    worktreeId: loop.worktreeId,
    worktreeLabel: loop.name,
    ...(isFolder && loop.paneKey ? { paneKey: loop.paneKey } : {}),
    isActiveWorktree: false
  }
  const offered = offerToAvatar(loopOfferInput(loop, event, { title, body }, args))
  if (offered === 'held' || event === 'completed') {
    return
  }
  if (!('Notification' in electron) || typeof electron.Notification?.isSupported !== 'function') {
    return
  }
  const settings = store.getSettings().notifications
  if (!settings.enabled || !electron.Notification.isSupported()) {
    return
  }
  try {
    void Promise.resolve(deliverNativeNotification(args, { title, body }, settings)).catch(
      (error) => {
        console.warn('[loops] notification failed:', error)
      }
    )
  } catch (error) {
    console.warn('[loops] notification failed:', error)
  }
}

const HELD_EVENT_STATES: readonly (readonly [LoopNotifyEvent, LoopState])[] = [
  ['needs-you', 'needs-you'],
  ['paused', 'paused'],
  ['cap-reached', 'paused']
]

/**
 * Resolves a loop's open avatar items once the loop leaves the state they were about: resumed,
 * stopped or completed. Fed every loop change; it acts only when a loop's state changes.
 */
export function createLoopItemResolver(
  resolve: (holdKey: string) => void
): (loop: { id: string; state: LoopState }) => void {
  const lastState = new Map<string, LoopState>()
  return ({ id, state }) => {
    if (lastState.get(id) === state) {
      return
    }
    lastState.set(id, state)
    for (const [event, heldState] of HELD_EVENT_STATES) {
      if (heldState !== state) {
        resolve(loopHoldKey(id, event))
      }
    }
  }
}
