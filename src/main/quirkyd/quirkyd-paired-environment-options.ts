import { createOrchestrationEnvironmentTransport } from '../ipc/runtime-environments/orchestration-environment-transport'
import type { RuntimeConstructionDependencies } from '../runtime/construction/runtime-construction-dependencies'
import type { QuirkyRuntimeRpcServer } from '../runtime/runtime-rpc'

type PairedEnvironmentRuntimeOptions = Required<
  Pick<RuntimeConstructionDependencies, 'orchestrationEnvironmentTransport' | 'getPairedDeviceName'>
>

/** Runtime options for this host's pairings: the servers it dials and the devices paired to it. */
export function createQuirkydPairedEnvironmentOptions(): {
  runtimeOptions: PairedEnvironmentRuntimeOptions
  /** RPC owns the device registry and starts after the runtime. */
  bindRpc: (rpc: Pick<QuirkyRuntimeRpcServer, 'getDeviceRegistry'>) => void
} {
  let rpc: Pick<QuirkyRuntimeRpcServer, 'getDeviceRegistry'> | null = null
  return {
    runtimeOptions: {
      orchestrationEnvironmentTransport: createOrchestrationEnvironmentTransport(),
      getPairedDeviceName: (pairedDeviceId) =>
        rpc?.getDeviceRegistry()?.getDevice(pairedDeviceId)?.name ?? null
    },
    bindRpc: (server) => {
      rpc = server
    }
  }
}
