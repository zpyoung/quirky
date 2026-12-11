import { mkdir } from 'node:fs/promises'
import { once } from 'node:events'
import path from 'node:path'
import { QuirkyRuntimeService } from '../../../src/main/runtime/quirky-runtime'
import { QuirkyRuntimeRpcServer } from '../../../src/main/runtime/runtime-rpc'
import { WebSocketTransport } from '../../../src/main/runtime/rpc/ws-transport'
import { readHostStatsTokenAnalytics } from '../../../src/main/usage/host-stats-token-analytics'
import { createQuirkydSecretStore } from '../../../src/main/quirkyd/quirkyd-secret-store'
import { setAppEnvironment } from '../../../src/shared/app-environment'
import { setSecretStore } from '../../../src/shared/secret-store'
import { STATS_TOKEN_ANALYTICS_RUNTIME_CAPABILITY } from '../../../src/shared/stats-token-analytics'
import { statsOwnerUsage, syntheticStatsUsageEndpoint } from './stats-owner-usage'

class LoopbackStatsServer extends QuirkyRuntimeRpcServer {
  issueOffer(name: string) {
    const listener = this.activeTransports.find((t) => t instanceof WebSocketTransport)
    const address = listener?.resolvedHost
    const port = listener?.resolvedPort
    if (address !== '127.0.0.1' || !port) {
      throw new Error('Stats fixture needs an OS-reported loopback listener')
    }
    const offer = this.createPairingOffer({ address, reach: 'this-computer', scope: 'runtime' })
    if (!offer.available) {
      throw new Error('Stats fixture could not mint a this-computer offer')
    }
    if (this.getDeviceRegistry()?.getDevice(offer.deviceId)?.pairingReach !== 'this-computer') {
      throw new Error('Stats fixture offer was not restricted to this computer')
    }
    return { name, pairingCode: offer.pairingUrl, address, port }
  }
}

class CompatibilityStatsRuntime extends QuirkyRuntimeService {
  override getStatus() {
    const status = super.getStatus()
    return {
      ...status,
      capabilities: status.capabilities?.filter(
        (c) => c !== STATS_TOKEN_ANALYTICS_RUNTIME_CAPABILITY
      )
    }
  }
}

async function run(root: string) {
  const closed = once(process, 'disconnect')
  setAppEnvironment({
    getPath: () => root,
    getAppPath: () => process.cwd(),
    getVersion: () => '0.0.0-stats-e2e',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: (code) => process.exit(code),
    getAppMetrics: () => []
  })
  const secretStore = createQuirkydSecretStore()
  if (
    !(await secretStore.prepare({
      keyDir: root,
      machineIdentity: () => 'stats-e2e',
      legacyKeyring: null,
      isTemporaryKeyDir: () => false
    }))
  ) {
    throw new Error('Could not initialize disposable fixture sealing')
  }
  setSecretStore(secretStore)

  const servers: LoopbackStatsServer[] = []
  try {
    const offers: ReturnType<LoopbackStatsServer['issueOffer']>[] = []
    for (const name of ['Studio', 'Travel', 'Compatibility host'] as const) {
      const userDataPath = path.join(root, name)
      await mkdir(userDataPath)
      const runtime =
        name === 'Compatibility host' ? new CompatibilityStatsRuntime() : new QuirkyRuntimeService()
      if (name !== 'Compatibility host') {
        runtime.setStatsTokenAnalyticsReader(() =>
          readHostStatsTokenAnalytics(syntheticStatsUsageEndpoint(statsOwnerUsage[name].tokens))
        )
      }
      const server = new LoopbackStatsServer({
        runtime,
        userDataPath,
        enableWebSocket: true,
        pinnedBindHost: '127.0.0.1',
        wsPort: 0
      })
      servers.push(server)
      await server.start()
      offers.push(server.issueOffer(name))
    }
    process.send?.(offers)
    await closed
  } finally {
    await Promise.all(servers.map((server) => server.stop()))
  }
}

const root = process.argv[2]
if (!root || !process.send) {
  throw new Error('Stats owner fixture must be forked with a disposable root')
}
void run(root).catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
