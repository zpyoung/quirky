import type { WebContents } from 'electron'
import type { RpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import { BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS } from './browser-guest-input-gesture'

const commandByGuest = new WeakMap<WebContents, string>()
const creditByGuest = new WeakMap<WebContents, { deviceId: string; time: number }>()

export async function runWithBrowserViewerInput<T>(
  guest: WebContents | null,
  caller: RpcCallerIdentity | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!guest || caller?.kind !== 'paired-device') {
    return run()
  }
  commandByGuest.set(guest, caller.deviceId)
  try {
    return await run()
  } finally {
    commandByGuest.delete(guest)
  }
}

export function creditBrowserViewerInput(guest: WebContents): void {
  const deviceId = commandByGuest.get(guest)
  if (deviceId) {
    creditByGuest.set(guest, { deviceId, time: Date.now() })
  } else {
    creditByGuest.delete(guest)
  }
}

export function takeBrowserViewerInputCredit(guest: WebContents): string | undefined {
  const credit = creditByGuest.get(guest)
  creditByGuest.delete(guest)
  if (credit) {
    const elapsed = Date.now() - credit.time
    if (elapsed >= 0 && elapsed <= BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS) {
      return credit.deviceId
    }
  }
  return undefined
}
