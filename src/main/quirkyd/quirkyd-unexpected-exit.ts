import { uptime } from 'node:os'
import type { QuirkydUnexpectedExit } from '../../shared/quirkyd-unexpected-exit'
import type { QuirkydLockRecord } from './quirkyd-instance-lock'

/** A reclaimed quirkyd lock from this boot means that run died; without boot evidence a reboot cannot be ruled out. */
export function reclaimedUnexpectedExit(
  holder: QuirkydLockRecord,
  self: Pick<QuirkydLockRecord, 'bootId'>,
  // Linux reads the kernel boot time; elsewhere the OS uptime gives it.
  bootStartedAtMs: number = Date.now() - uptime() * 1000
): QuirkydUnexpectedExit | null {
  const sameBoot =
    holder.bootId && self.bootId
      ? holder.bootId === self.bootId
      : Date.parse(holder.acquiredAt) >= bootStartedAtMs
  return holder.role !== 'desktop' && sameBoot
    ? { pid: holder.pid, version: holder.version, acquiredAt: holder.acquiredAt }
    : null
}

let previousUnexpectedExit: QuirkydUnexpectedExit | null = null
let runFailed = false

/** A fatal stop keeps the instance lock, so the next start reports this run as unexpected. */
export function markQuirkydRunFailed(): void {
  runFailed = true
}

export function quirkydRunFailed(): boolean {
  return runFailed
}

/** Set once from the startup lock acquisition, before readiness publishes health. */
export function recordQuirkydPreviousUnexpectedExit(exit: QuirkydUnexpectedExit | null): void {
  previousUnexpectedExit = exit
}

export function quirkydPreviousUnexpectedExit(): QuirkydUnexpectedExit | null {
  return previousUnexpectedExit
}
