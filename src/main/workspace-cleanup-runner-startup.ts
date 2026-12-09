import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { Store } from './persistence'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import { setWorkspaceCleanupRunner } from './workspace-cleanup-runner-registry'

/**
 * Starts the runner for the repos this process owns: desktop main for local, each quirkyd for its own.
 * Cleanup is an opt-in background service, so a failure to start it never blocks app readiness.
 */
export function startWorkspaceCleanupRunner(
  runtime: QuirkyRuntimeService,
  store: Store
): WorkspaceCleanupRunner | null {
  let runner: WorkspaceCleanupRunner | null = null
  try {
    const historyDirectory = store.getProfileStorageDirectory()
    if (!historyDirectory) {
      return null
    }
    runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory })
    runner.start()
    setWorkspaceCleanupRunner(runtime, runner)
    return runner
  } catch (error) {
    console.warn('[workspace-cleanup] runner did not start:', error)
    runner?.stop()
    return null
  }
}
