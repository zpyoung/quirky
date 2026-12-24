import { app } from 'electron'
import type { TerminalLimitStatus } from '../../shared/terminal-limit-policy'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'

const WARN_SHARE = 0.9
const REARM_SHARE = 0.8
const CHECK_INTERVAL_MS = 60_000
const NOTIFICATION_ID = 'terminal-limit-near'

export type TerminalLimitNotice = { title: string; body: string }

/** The plain-words notice for a Mac close to its terminal maximum. */
export function terminalLimitNotice(inUse: number, maximum: number): TerminalLimitNotice {
  return {
    title: 'Quirky is close to its terminal limit',
    body:
      `${maximum} terminals is the most this Mac can run, and ${inUse} are open across every Quirky on it. ` +
      'Ask the avatar to clean up merged worktrees to free some.'
  }
}

/**
 * Tells the person once when the terminals open across every Quirky on this Mac near the
 * maximum, and again only after the count has dropped clearly below and risen back.
 * A status without a shared count (an older daemon) never warns.
 */
export class TerminalLimitWarning {
  private warned = false
  private sending = false

  constructor(private readonly notify: (notice: TerminalLimitNotice) => Promise<boolean>) {}

  async check(status: TerminalLimitStatus | null): Promise<void> {
    const inUse = status?.terminalsInUse
    if (!status || typeof inUse !== 'number' || this.sending) {
      return
    }
    const maximum = status.maxTerminals
    if (inUse < Math.floor(maximum * REARM_SHARE)) {
      this.warned = false
      return
    }
    if (this.warned || inUse < Math.floor(maximum * WARN_SHARE)) {
      return
    }
    this.sending = true
    try {
      this.warned = await this.notify(terminalLimitNotice(inUse, maximum))
    } finally {
      this.sending = false
    }
  }
}

async function dispatchTerminalLimitNotice(notice: TerminalLimitNotice): Promise<boolean> {
  const service = getActiveNotificationDeliveryService()
  if (service === null) {
    return false
  }
  await service.dispatch({
    source: 'avatar',
    notificationId: NOTIFICATION_ID,
    attentionKey: NOTIFICATION_ID,
    title: notice.title,
    body: notice.body
  })
  return true
}

/** Checks this Mac's shared terminal count on a slow timer; never touches a terminal start. */
export function startTerminalLimitWarning(runtime: {
  terminalLimit(): Promise<TerminalLimitStatus | null>
}): void {
  const warning = new TerminalLimitWarning(dispatchTerminalLimitNotice)
  const timer = setInterval(() => {
    void runtime
      .terminalLimit()
      .then((status) => warning.check(status))
      .catch(() => undefined)
  }, CHECK_INTERVAL_MS)
  timer.unref()
  app.once('will-quit', () => clearInterval(timer))
}
