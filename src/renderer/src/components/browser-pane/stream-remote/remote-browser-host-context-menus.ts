import { createBrowserUuid } from '@/lib/browser-uuid'
import type {
  BrowserContextMenuPress,
  BrowserContextMenuTarget
} from '../../../../../shared/browser-guest-events'
import type { BrowserScreencastContextMenuResult } from '../../../../../shared/runtime-browser-contracts'

const MENU_WAIT_MS = 3_000

type MenuPress = {
  clientX: number
  clientY: number
  request: BrowserContextMenuPress
  sentAt: number | null
}

type MenuReport = {
  clientX: number
  clientY: number
  requestId: string
  menu: BrowserContextMenuTarget
}

export class RemoteBrowserHostContextMenus {
  private subscriptionId: string | null = null
  private pending: MenuPress | null = null
  private listener: ((report: MenuReport | null) => void) | null = null

  get supported(): boolean {
    return this.subscriptionId !== null
  }

  setSubscription(subscriptionId: string | null): void {
    if (subscriptionId !== null && this.subscriptionId === subscriptionId) {
      return
    }
    this.subscriptionId = subscriptionId
    this.pending = null
    this.listener?.(null)
  }

  notePress(clientX: number, clientY: number, x: number, y: number): MenuPress | null {
    if (!this.subscriptionId) {
      return null
    }
    this.listener?.(null)
    this.pending = {
      clientX,
      clientY,
      request: { subscriptionId: this.subscriptionId, requestId: createBrowserUuid(), x, y },
      sentAt: null
    }
    return this.pending
  }

  sendPress(press: MenuPress): BrowserContextMenuPress | undefined {
    if (this.pending !== press) {
      return undefined
    }
    press.sentAt = performance.now()
    return press.request
  }

  clearPress(press = this.pending): void {
    if (this.pending === press) {
      this.pending = null
    }
  }

  setListener(listener: ((report: MenuReport | null) => void) | null): void {
    this.listener = listener
  }

  deliver({ requestId, menu }: BrowserScreencastContextMenuResult): void {
    const press = this.pending
    if (!press || press.sentAt === null || press.request.requestId !== requestId) {
      return
    }
    this.pending = null
    if (performance.now() - press.sentAt <= MENU_WAIT_MS) {
      this.listener?.({ clientX: press.clientX, clientY: press.clientY, requestId, menu })
    }
  }
}
