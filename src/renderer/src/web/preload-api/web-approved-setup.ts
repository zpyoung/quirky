import type {
  RunApprovedWorktreeSetupArgs,
  RunApprovedWorktreeSetupResult
} from '../../../../shared/worktree/create-types'

/** A paired web client proves a device, not that the owner is at the host, so it never starts
 *  reviewed setup; the host's own app does. */
export async function runApprovedSetupOnWebHost(
  _args: RunApprovedWorktreeSetupArgs
): Promise<RunApprovedWorktreeSetupResult> {
  return { status: 'host_only' }
}
