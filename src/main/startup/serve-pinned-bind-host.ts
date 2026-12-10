import { WS_BIND_HOST_LOOPBACK } from '../runtime/runtime-rpc/runtime-rpc-pairing-types'
import type { ServeOptions } from './serve-options'

export function resolveServePinnedBindHost(input: {
  quirkydSidecar: boolean
  serveOptions: Pick<ServeOptions, 'bind'> | null | undefined
}): string | undefined {
  // quirkyd reaches its browser sidecar only over the Unix socket; keep its WS off the network.
  if (input.quirkydSidecar) {
    return WS_BIND_HOST_LOOPBACK
  }
  return input.serveOptions?.bind
}
