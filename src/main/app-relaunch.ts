import { app } from 'electron'
import type { CrashReportBreadcrumbData } from '../shared/crash-reporting'
import { recordDurableCrashBreadcrumb } from './crash-reporting/durable-crash-breadcrumb'
import { runWithLaunchPath } from './startup/hydrate-shell-path'
import { announceRuntimeRestart } from './runtime/runtime-restart-marker-file'
import { BACKGROUND_OPEN_ARG } from '../shared/background-open-argv'

export type AppRelaunchReason =
  | 'admin-restart'
  | 'gpu-fallback'
  | 'profile-switch'
  | 'profile-transfer'
  | 'renderer-request'

// profile switches and transfers restart into another profile, so CLI callers must not wait for this one
const SAME_PROFILE_RELAUNCH_REASONS: ReadonlySet<AppRelaunchReason> = new Set([
  'admin-restart',
  'gpu-fallback',
  'renderer-request'
])

export function relaunchApp(
  reason: AppRelaunchReason,
  data?: CrashReportBreadcrumbData,
  options?: Electron.RelaunchOptions
): void {
  // Why: the current process can exit immediately after app.relaunch(), so
  // persist the cause before Electron schedules the replacement process.
  recordDurableCrashBreadcrumb('app_relaunch_requested', { ...data, reason })
  if (SAME_PROFILE_RELAUNCH_REASONS.has(reason)) {
    announceRuntimeRestart('relaunch')
  }
  runWithLaunchPath(() => app.relaunch(options ?? defaultRelaunchOptions()))
}

// The user restarted Quirky, so the new window comes forward even when `quirky open` started this one.
function defaultRelaunchOptions(): Electron.RelaunchOptions | undefined {
  if (!process.argv.includes(BACKGROUND_OPEN_ARG)) {
    return undefined
  }
  return { args: process.argv.slice(1).filter((arg) => arg !== BACKGROUND_OPEN_ARG) }
}

export async function runBeforeRelaunchCleanup(
  onBeforeRelaunch?: () => void | Promise<void>
): Promise<void> {
  try {
    await onBeforeRelaunch?.()
  } catch (error) {
    // Why: best-effort cleanup must never block relaunch; log only error.name to avoid leaking secrets.
    console.warn(
      '[app] Pre-relaunch cleanup failed; continuing relaunch:',
      error instanceof Error ? error.name : typeof error
    )
  }
}
