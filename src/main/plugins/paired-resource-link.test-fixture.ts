import { BUILD_RESOURCE_DECLARATION } from '../../packages/plugin-sdk/live-resources-fixtures'
import { PLUGIN_LIVE_RESOURCES_CAPABILITY } from '../../shared/host-runtime-capabilities'
import type { PairedResourceMessage } from '../../shared/plugins/paired-live-resources'
import {
  PairedResourceFollower,
  type PairedResourceHandlers,
  type PairedResourcePort,
  type PairedResourceState,
  type PairedResourceTarget
} from '../../shared/plugins/paired-resource-follower'
import {
  PluginLiveResourceAcknowledgeParams,
  PluginLiveResourceReleaseParams,
  PluginLiveResourceSubscribeParams
} from '../../shared/rpc-contract/plugins-params'
import {
  BUILD,
  PROJECT,
  providerManifest,
  type LiveResourceHost
} from './live-resource-host.test-fixture'
import type { PairedDevice } from './paired-live-resource-streams'

const [V1, V2] = BUILD_RESOURCE_DECLARATION.versions
export const READER = 'lab.board'
export const BOTH_PAIRED = [
  { ...V1, paired: true },
  { ...V2, paired: true }
]
/** Keeps cost and reviewer on the host. */
export const V1_PAIRED = [{ ...V1, paired: true }, V2]
export const pairedManifest = (versions: object[] = V1_PAIRED) => providerManifest({ versions })

/** One device's connection to one host. It carries JSON only, and can be slow, cut or lossy. */
export function pairedLink(host: LiveResourceHost, deviceId = 'phone') {
  const { streams } = host.workflows.liveResources
  const connections = new Map<AbortController, PairedResourceHandlers>()
  const waiting: (() => void)[] = []
  const link = {
    isPaired: true,
    isDown: false,
    /** Frames stay on the way until `arrive`. */
    isSlow: false,
    losesReleases: false,
    capabilities: [PLUGIN_LIVE_RESOURCES_CAPABILITY] as string[],
    /** Everything the host put on the wire, whether or not it arrived. */
    sent: [] as PairedResourceMessage[],
    requests: [] as string[]
  }
  const device: PairedDevice = {
    deviceId,
    credentialRevision: 1,
    isCurrent: () => link.isPaired
  }
  const reach = () => {
    if (link.isDown) {
      throw new Error('offline')
    }
  }
  const port: PairedResourcePort = {
    async capabilities() {
      reach()
      return link.capabilities
    },
    async acknowledge(params) {
      link.requests.push('acknowledge')
      reach()
      const { stream, sequence } = PluginLiveResourceAcknowledgeParams.parse(params)
      return { held: await streams.acknowledge(device, stream, sequence) }
    },
    async release(params) {
      link.requests.push('release')
      reach()
      if (!link.losesReleases) {
        streams.release(device, PluginLiveResourceReleaseParams.parse(params).handle)
      }
      return { released: true }
    },
    async subscribe(params, handlers) {
      link.requests.push('subscribe')
      reach()
      const request = PluginLiveResourceSubscribeParams.parse(JSON.parse(JSON.stringify(params)))
      const connection = new AbortController()
      connections.set(connection, handlers)
      const deliver = (message: PairedResourceMessage) => {
        link.sent.push(message)
        const wire = JSON.stringify(message)
        const arrive = () => connections.get(connection)?.onEvent(JSON.parse(wire))
        if (link.isSlow) {
          waiting.push(arrive)
        } else {
          arrive()
        }
      }
      streams
        .serve(device, request, deliver, connection.signal)
        .catch((error) => connections.get(connection)?.onError({ message: error.message }))
      // Like the shared control socket, which only stops listening.
      return {
        unsubscribe: () => connections.has(connection) && connections.set(connection, SILENT)
      }
    }
  }
  return Object.assign(link, {
    device,
    port,
    frames: () => link.sent.flatMap((message) => (message.type === 'frame' ? [message] : [])),
    /** Delivers what was on the way. */
    arrive: () => waiting.splice(0).forEach((deliver) => deliver()),
    cut() {
      link.isDown = true
      waiting.length = 0
      for (const [connection, handlers] of connections) {
        connections.delete(connection)
        connection.abort()
        handlers.onClose()
      }
    }
  })
}
const SILENT: PairedResourceHandlers = { onEvent: () => {}, onError: () => {}, onClose: () => {} }
export type PairedLink = ReturnType<typeof pairedLink>

/** Follows the fixture's build the way a phone or a remote desktop does. */
export function followPaired(link: PairedLink, target: Partial<PairedResourceTarget> = {}) {
  const states: PairedResourceState[] = []
  const follower = new PairedResourceFollower(
    link.port,
    {
      reader: READER,
      resource: target.resource ?? BUILD,
      schemas: target.schemas ?? [1, 2],
      ...(target.workspace ? { workspace: target.workspace } : { projectKey: PROJECT })
    },
    (state) => states.push(state)
  )
  const last = () => states.at(-1)
  const view = () => {
    const state = last()
    return state && 'view' in state ? state.view : null
  }
  return {
    states,
    last,
    view,
    build: () => view()?.records.get('summary') ?? null,
    pause: () => follower.pause(),
    resume: () => follower.resume(),
    release: () => follower.release()
  }
}
