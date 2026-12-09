import { hydrateShellPath, mergePathSegments } from '../startup/hydrate-shell-path'
import type { PreflightRuntimeContext } from './preflight-runtime-target'

export async function hydrateShellPathForAgentDetection(
  _context?: PreflightRuntimeContext,
  force: boolean | 'if-idle' = false
): Promise<void> {
  // Why: remote runtime servers may inherit a sparse daemon/SSH PATH even
  // though the user's shell can run the agents.
  const hydration = await (force ? hydrateShellPath({ force }) : hydrateShellPath())
  if (hydration.ok) {
    mergePathSegments(hydration.segments)
  }
}
