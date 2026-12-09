import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { Store } from './persistence'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import { setWorkspaceCleanupRunner } from './workspace-cleanup-runner-registry'

/** Starts the runner for the repos this process owns: desktop main for local, each quirkyd for its own. */
export function startWorkspaceCleanupRunner(
  runtime: QuirkyRuntimeService,
  store: Store
): WorkspaceCleanupRunner | null {
  const historyDirectory = store.getProfileStorageDirectory()
  if (!historyDirectory) {
    return null
  }
  const runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory })
  setWorkspaceCleanupRunner(runtime, runner)
  runner.start()
  return runner
}
