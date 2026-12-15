/** How a managed-server setup that did not finish ends: with SSH's own reason, or as an unserved status. */
import type { SshTarget } from '../../shared/ssh-types'
import type {
  HostServerOnConnectDeps,
  HostServerOnConnectResult
} from './ssh-host-server-on-connect'
import { quirkydMigrationConflictGuidance } from './quirkyd-migration-conflict-guidance'
import { boundedDetail, setupFailure, type SetupFailure } from './ssh-host-server-setup-failure'
import { isSshSessionStartFailure } from './ssh-session-start-failure'
import { classifyQuirkydHostUnavailable } from '../quirkyd/quirkyd-host-unavailable'
import { SshMacArchitectureUnsupportedError } from './ssh-remote-platform'

export function setupFailed(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  error: unknown,
  empty: boolean
): Promise<HostServerOnConnectResult> {
  console.warn('[ssh] Managed Quirky server setup failed:', error)
  if (isSshSessionStartFailure(error)) {
    return sshSessionStartFailed(target, deps, empty, error)
  }
  if (error instanceof SshMacArchitectureUnsupportedError) {
    return unfinished(target, deps, null, empty, 'refused', setupFailure(error))
  }
  const unavailable = classifyQuirkydHostUnavailable(error)
  const conflict = empty ? null : quirkydMigrationConflictGuidance(error)
  if (conflict) {
    return unfinished(target, deps, unavailable, empty, 'refused', { detail: conflict })
  }
  return unfinished(target, deps, unavailable, empty, 'failed', setupFailure(error))
}

/** SSH never connected, so nothing was learned about the server: fail the connect with SSH's reason. */
async function sshSessionStartFailed(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  empty: boolean,
  error: unknown
): Promise<HostServerOnConnectResult> {
  const result = await unfinished(target, deps, null, empty, 'failed', setupFailure(error))
  // a held move keeps its own status, which offers the way to finish or undo it
  if (result.route === 'unserved' && result.held) {
    return result
  }
  throw error
}

export function deferred(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  result: { code: string; reason: string },
  empty: boolean
): Promise<HostServerOnConnectResult> {
  console.warn(`[ssh] Managed Quirky server setup deferred (${result.code}):`, result.reason)
  const unavailable = classifyQuirkydHostUnavailable({ code: result.code })
  return unfinished(target, deps, unavailable, empty, 'deferred', {
    detail: result.reason,
    code: result.code
  })
}

/**
 * A setup that stopped short: its claim or fence goes first, since a fenced host refuses the relay
 * and nothing remote serves it yet. A host quirkyd can't run on also records why.
 */
async function unfinished(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  unavailable: string | null,
  empty: boolean,
  reason: 'deferred' | 'failed' | 'refused',
  failure: SetupFailure
): Promise<HostServerOnConnectResult> {
  try {
    await (empty ? deps.abandonDeploy(target) : deps.abandonConversion(target))
  } catch (error) {
    // A staged or registered destination keeps its fence; the connect reports it below.
    console.warn('[ssh] The managed Quirky server setup keeps its fence:', error)
  }
  // Why re-read: only the journal says whether the abort released the host or left it locked.
  const held = !empty && !unavailable && deps.hasUnfinishedConversion(target)
  if (!unavailable) {
    // Shown under the SSH host, with the host's quirkyd.log tail when the failure carries one.
    return {
      route: 'unserved',
      reason,
      detail: boundedDetail(failure.detail),
      ...(failure.code ? { code: failure.code } : {}),
      ...(failure.contactLost ? { contactLost: true as const } : {}),
      ...(failure.nodeDownloadBlocked ? { nodeDownloadBlocked: failure.nodeDownloadBlocked } : {}),
      ...(held ? { held: true as const } : {})
    }
  }
  deps.recordUnavailable(target, unavailable)
  return { route: 'unserved', reason: 'quirkyd_unavailable', detail: unavailable }
}
