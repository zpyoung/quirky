import type { WebContents } from 'electron'
import type { RpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import { BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS } from './browser-guest-input-gesture'

type GuestIdentity = Pick<WebContents, 'id'>
type InputCredit = { deviceId: string; time: number }
type PrintCreditTarget = { root: GuestIdentity; printable: boolean }

const commandByGuest = new WeakMap<GuestIdentity, string>()
const creditByGuest = new WeakMap<GuestIdentity, InputCredit>()
const printCreditByRootGuest = new WeakMap<GuestIdentity, InputCredit>()
const printTargetByGuest = new WeakMap<GuestIdentity, () => PrintCreditTarget | null>()

export async function runWithBrowserViewerInput<T>(
  guest: GuestIdentity | null,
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

export function watchBrowserPrintInput(
  guest: GuestIdentity,
  resolveTarget: () => PrintCreditTarget | null
): () => void {
  printTargetByGuest.set(guest, resolveTarget)
  return () => {
    if (printTargetByGuest.get(guest) === resolveTarget) {
      printTargetByGuest.delete(guest)
    }
  }
}

export function creditBrowserViewerInput(guest: GuestIdentity): void {
  const deviceId = commandByGuest.get(guest)
  const credit = deviceId ? { deviceId, time: Date.now() } : undefined
  if (credit) {
    creditByGuest.set(guest, credit)
  } else {
    creditByGuest.delete(guest)
  }
  recordPrintCredit(guest, credit)
}

export function creditBrowserViewerPrintInput(guest: GuestIdentity): void {
  const deviceId = commandByGuest.get(guest)
  recordPrintCredit(guest, deviceId ? { deviceId, time: Date.now() } : undefined)
}

function recordPrintCredit(guest: GuestIdentity, credit: InputCredit | undefined): void {
  const target = printTargetByGuest.get(guest)?.()
  if (!target) {
    return
  }
  if (credit && target.printable) {
    printCreditByRootGuest.set(target.root, credit)
  } else {
    withdrawBrowserPrintCredit(target.root)
  }
}

export function withdrawBrowserPrintCredit(rootGuest: GuestIdentity): void {
  printCreditByRootGuest.delete(rootGuest)
}

export function browserViewerWithPrintCredit(rootGuest: GuestIdentity): string | undefined {
  return recentDevice(printCreditByRootGuest.get(rootGuest))
}

export function takeBrowserViewerInputCredit(guest: GuestIdentity): string | undefined {
  const credit = creditByGuest.get(guest)
  creditByGuest.delete(guest)
  return recentDevice(credit)
}

function recentDevice(credit: InputCredit | undefined): string | undefined {
  if (credit) {
    const elapsed = Date.now() - credit.time
    if (elapsed >= 0 && elapsed <= BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS) {
      return credit.deviceId
    }
  }
  return undefined
}
