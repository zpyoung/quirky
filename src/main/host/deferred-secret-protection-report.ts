import { runAfterFirstWindowShown } from '../startup/first-window-deferral'
import { reportSecretProtectionGap } from './secret-protection-report'
import { mapSecretOperation, type SecretOperation } from '../../shared/secret-store'

/**
 * Run the at-rest secret protection report once the app is up, never before.
 *
 * Keep the diagnostic out of the way of the first window, including when Keychain needs input.
 */

// Why a fallback as well as the window event: `ready-to-show` can fail to fire at all
// when the GPU/driver cannot present (see main-window-state-lifecycle), and headless
// serve has no window to wait on.
const REPORT_FALLBACK_MS = 15_000

export function scheduleSecretProtectionGapReport({
  deferUntilFirstWindow,
  skipInDevelopment = false,
  ...options
}: {
  dataFile: string
  force?: boolean
  log?: (message: string) => void
  /**
   * Headless serve reports inline because it never opens a window.
   */
  deferUntilFirstWindow: boolean
  /** Development profiles are disposable/isolated and must not trigger OS keychain UI. */
  skipInDevelopment?: boolean
}): SecretOperation<void> {
  if (skipInDevelopment && !options.force) {
    return
  }

  if (!deferUntilFirstWindow) {
    return mapSecretOperation(reportSecretProtectionGap(options), () => undefined)
  }

  const failed = (error: unknown): void => {
    try {
      ;(options.log ?? console.warn)(
        `[secrets] could not run the deferred protection report: ${String(error)}`
      )
    } catch {
      // A throwing log sink must not end the process.
    }
  }
  const report = (): void => {
    try {
      const result = reportSecretProtectionGap(options)
      if (result instanceof Promise) {
        void result.catch(failed)
      }
    } catch (error) {
      failed(error)
    }
  }

  runAfterFirstWindowShown(report, REPORT_FALLBACK_MS)
}
