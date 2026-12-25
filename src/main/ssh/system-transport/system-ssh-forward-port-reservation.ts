/**
 * The port a system SSH forward will listen on. OpenSSH binds `-L 0` to a port it never reports,
 * so port 0 is resolved to a free one here first, and a fixed port an earlier Quirky left bound is
 * recovered here before the caller gives up on it.
 */
import { bindLoopbackPort } from '../../loopback-port-bind'
import { stopOrphanedQuirkySshForward } from './system-ssh-orphaned-forward'

/**
 * The port the forward should be spawned on: `localPort`, or a free one when it is 0. Recovery is
 * only ever attempted on a port already in use, and only from what the caller supplies — a forward
 * process to stop, a master to ask — so a port held by anything else keeps reporting the bind error.
 */
export async function reserveLocalForwardPort(
  localPort: number,
  orphanArgs?: readonly string[],
  cancelMuxedForward?: () => Promise<boolean>
): Promise<number> {
  try {
    return await bindLoopbackPort(localPort)
  } catch (error) {
    const inUse = error instanceof Error && error.cause === 'EADDRINUSE'
    if (!inUse || !(await releaseLocalForwardPort(localPort, orphanArgs, cancelMuxedForward))) {
      throw error
    }
    return bindLoopbackPort(localPort)
  }
}

/** True when a forward an earlier Quirky left on `localPort` was released, by process or by master. */
async function releaseLocalForwardPort(
  localPort: number,
  orphanArgs?: readonly string[],
  cancelMuxedForward?: () => Promise<boolean>
): Promise<boolean> {
  // Why: a fixed port (a managed tunnel's) may be held by the same forward an earlier Quirky
  // orphaned; `orphanArgs` is that forward's argv, the only process recovery may stop.
  if (orphanArgs && (await stopOrphanedQuirkySshForward(localPort, orphanArgs))) {
    return true
  }
  // Why second: a muxed forward outlives its process, so no argv on the table can match it.
  return cancelMuxedForward ? cancelMuxedForward() : false
}
