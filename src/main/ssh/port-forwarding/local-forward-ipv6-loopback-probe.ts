import { assertPortNotShadowingListener } from '../../runtime/rpc/shadowed-port-probe'

// Loopback answers at once on POSIX, so a short wait also means nothing listens.
const IPV6_LOOPBACK_PROBE_TIMEOUT_MS = 150

/** Throws EADDRINUSE when a local server answers on [::1]:`localPort`, where a browser tries localhost first. */
export function assertIpv6LoopbackPortFree(localPort: number): Promise<void> {
  return assertPortNotShadowingListener('::1', localPort, IPV6_LOOPBACK_PROBE_TIMEOUT_MS)
}
