/** How a managed-server setup that did not finish ends: with SSH's own reason, or as an unserved status. */
import type { SshTarget } from '../../shared/ssh-types'
import type {
  HostServerOnConnectDeps,
  HostServerOnConnectResult
} from './ssh-host-server-on-connect'
import { boundedDetail, setupFailure, type SetupFailure } from './ssh-host-server-setup-failure'
import { isSshSessionStartFailure } from './ssh-session-start-failure'
import { classifyQuirkydHostUnavailable } from '../quirkyd/quirkyd-host-unavailable'
import { SshMacArchitectureUnsupportedError } from './ssh-remote-platform'

export function setupFailed(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  error: unknown
): Promise<HostServerOnConnectResult> {
  console.warn('[ssh] Managed Quirky server setup failed:', error)
  if (isSshSessionStartFailure(error)) {
    return sshSessionStartFailed(target, deps, error)
  }
  if (error instanceof SshMacArchitectureUnsupportedError) {
    return unfinished(target, deps, null, 'refused', setupFailure(error))
  }
  return unfinished(
    target,
    deps,
    classifyQuirkydHostUnavailable(error),
    'failed',
    setupFailure(error)
  )
}

/** SSH never connected, so nothing was learned about the server: fail the connect with SSH's reason. */
async function sshSessionStartFailed(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  error: unknown
): Promise<never> {
  await unfinished(target, deps, null, 'failed', setupFailure(error))
  throw error
}

export function deferred(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  result: { code: string; reason: string }
): Promise<HostServerOnConnectResult> {
  console.warn(`[ssh] Managed Quirky server setup deferred (${result.code}):`, result.reason)
  const unavailable = classifyQuirkydHostUnavailable({ code: result.code })
  return unfinished(target, deps, unavailable, 'deferred', {
    detail: result.reason,
    code: result.code
  })
}

/**
 * A setup that stopped short: its claim goes first, since nothing remote serves the host yet. A
 * host quirkyd can't run on also records why.
 */
async function unfinished(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  unavailable: string | null,
  reason: 'deferred' | 'failed' | 'refused',
  failure: SetupFailure
): Promise<HostServerOnConnectResult> {
  try {
    await deps.abandonDeploy(target)
  } catch (error) {
    // A registered server keeps its claim; the connect reports the failure below.
    console.warn('[ssh] The managed Quirky server setup keeps its claim:', error)
  }
  if (!unavailable) {
    // Shown under the SSH host, with the host's quirkyd.log tail when the failure carries one.
    return {
      route: 'unserved',
      reason,
      detail: boundedDetail(failure.detail),
      ...(failure.code ? { code: failure.code } : {}),
      ...(failure.contactLost ? { contactLost: true as const } : {}),
      ...(failure.nodeDownloadBlocked ? { nodeDownloadBlocked: failure.nodeDownloadBlocked } : {})
    }
  }
  deps.recordUnavailable(target, unavailable)
  return { route: 'unserved', reason: 'quirkyd_unavailable', detail: unavailable }
}
