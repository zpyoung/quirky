import type { WebContents } from 'electron'
import { isAgentRpcCaller, type RpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import { BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS } from './browser-guest-input-gesture'

const commandByGuest = new WeakMap<WebContents, { deviceId?: string }>()
const creditByGuest = new WeakMap<WebContents, { deviceId: string; time: number }>()

export async function runWithBrowserViewerInput<T>(
  guest: WebContents | null,
  caller: RpcCallerIdentity | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!guest || !caller || isAgentRpcCaller(caller)) {
    return run()
  }
  const command = { deviceId: caller.kind === 'paired-device' ? caller.deviceId : undefined }
  commandByGuest.set(guest, command)
  try {
    return await run()
  } finally {
    if (commandByGuest.get(guest) === command) {
      commandByGuest.delete(guest)
    }
  }
}

export function creditBrowserViewerInput(guest: WebContents): boolean {
  const command = commandByGuest.get(guest)
  const deviceId = command?.deviceId
  if (deviceId) {
    creditByGuest.set(guest, { deviceId, time: Date.now() })
  } else {
    creditByGuest.delete(guest)
  }
  return command !== undefined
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
