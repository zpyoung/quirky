import type {
  QuirkyUninstallFinishAction,
  QuirkyUninstallPlan,
  QuirkyUninstallRunStepArgs
} from '../../../shared/uninstall/quirky-uninstall-types'

export type QuirkyUninstallApi = {
  /** Read-only: what the cleanup would change on this machine. */
  getPlan: () => Promise<QuirkyUninstallPlan>
  /** Runs one step and returns the whole plan with that step's entries updated. */
  runStep: (args: QuirkyUninstallRunStepArgs) => Promise<QuirkyUninstallPlan>
  finish: (action: QuirkyUninstallFinishAction) => Promise<void>
}
