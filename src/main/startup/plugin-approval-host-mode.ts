import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

/** Lets an app started as `quirky serve` decide plugin approvals over its CLI. A desktop app, or a
 *  process that can't tell what it is, never does. */
export function declarePluginApprovalHostMode(
  runtime: Pick<QuirkyRuntimeService, 'declarePluginApprovalsHeadless'>,
  { isServeMode }: { isServeMode: boolean }
): void {
  if (isServeMode) {
    runtime.declarePluginApprovalsHeadless()
  }
}
