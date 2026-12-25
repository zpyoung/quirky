import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  LIVE_RESOURCE_CONTRACT,
  resourceIdentity,
  type ResourceAddress,
  type ResourceFrame
} from '../../packages/plugin-sdk/live-resources'
import type {
  PairedResourceMessage,
  PairedResourceUnavailableReason
} from '../../shared/plugins/paired-live-resources'
import type { PluginLiveResourceSubscribeRequest } from '../../shared/rpc-contract/plugins-params'
import { redactFrame } from './paired-resource-redaction'
import { deviceGrants } from './plugin-device-grants'
import { offersPairedVersion, type LiveResourcePorts } from './plugin-live-resources'
import type { LiveResourceSubscription, PluginLiveSubscriptions } from './plugin-live-subscriptions'
import {
  currentProjectGrants,
  projectOfWorkspace,
  type ProjectIdentities
} from './plugin-project-scopes'

/** Long enough to reconnect after a network change, so the view is still there to continue. */
export const PAIRED_STREAM_LEASE_MS = 45_000
export const PAIRED_STREAM_LIMITS = { perDevice: 8, total: 24, frameBytes: 768 * 1024 } as const

/** What the transport proved about the caller. Nothing in it comes from the request. */
export type PairedDevice = {
  deviceId: string
  credentialRevision: number
  /** False once the device was unpaired or its credential was replaced. */
  isCurrent: () => boolean
}

type Target = Pick<PluginLiveResourceSubscribeRequest, 'projectKey' | 'workspace'>
type Stream = {
  id: string
  slot: string
  device: PairedDevice
  readerKey: string
  target: Target
  projectKey: string
  /** Null while disconnected. The view stays warm until the lease ends. */
  emit: ((message: PairedResourceMessage) => void) | null
  view: AbortController
  subscription: LiveResourceSubscription | null
  /** The rights behind the view that the device holds. Null when it holds none that may continue. */
  grant: string | null
  /** Set by the first frame. */
  address: ResourceAddress | null
  sequence: number
  acknowledged: number
  hasLeftProject: boolean
  timer?: ReturnType<typeof setTimeout>
  finished: PromiseWithResolvers<void>
}

/**
 * Sends live resources to paired devices over their own RPC connection. One frame is in flight at a
 * time, so a slow link gets fewer, larger steps and the host never queues.
 */
export class PairedLiveResourceStreams {
  private readonly streams = new Map<string, Stream>()
  /** New for each run of the host, so a grant from before a restart or from another host never fits. */
  private readonly grantKey = randomBytes(32)

  constructor(
    private readonly ports: LiveResourcePorts,
    private readonly subscriptions: PluginLiveSubscriptions,
    private readonly catalog?: () => Promise<ProjectIdentities>
  ) {}

  /** Settles once the stream ended or its connection closed. */
  async serve(
    device: PairedDevice,
    request: PluginLiveResourceSubscribeRequest,
    emit: (message: PairedResourceMessage) => void,
    signal: AbortSignal
  ): Promise<void> {
    const { contracts, handle, reader: readerKey, resource, resume, schemas } = request
    const target = { projectKey: request.projectKey, workspace: request.workspace }
    const projectKey = await this.projectOf(target)
    if (signal.aborted) {
      return
    }
    if (!projectKey || !mayRead(device, readerKey, projectKey)) {
      throw new Error('scope_denied')
    }
    const refuse = (reason: PairedResourceUnavailableReason) => {
      emit({ type: 'unavailable', reason })
      emit({ type: 'end' })
    }
    if (!contracts.includes(LIVE_RESOURCE_CONTRACT)) {
      return refuse('unsupported_client')
    }
    const slot = JSON.stringify([device.deviceId, handle])
    const previous = this.streams.get(slot)
    if (!previous && !this.makeRoom(device.deviceId)) {
      return refuse('too_many_subscriptions')
    }

    const stream: Stream = {
      id: randomUUID(),
      slot,
      device,
      readerKey,
      target,
      projectKey,
      emit,
      view: new AbortController(),
      subscription: null,
      grant: null,
      address: null,
      sequence: 0,
      acknowledged: 0,
      hasLeftProject: false,
      finished: Promise.withResolvers()
    }
    this.streams.set(slot, stream)
    signal.addEventListener('abort', () => this.disconnect(stream), { once: true })
    const opening = this.subscriptions.subscribe(
      {
        readerKey,
        principal: JSON.stringify([device.deviceId, device.credentialRevision]),
        audience: { pairedSchemas: schemas },
        isCurrent: () => !stream.hasLeftProject && mayRead(device, readerKey, projectKey)
      },
      { projectKey, resource, since: resume?.cursor },
      () => this.flush(stream),
      stream.view.signal
    )
    // The new view is attached by now, so letting go of the old one keeps the shared read warm.
    if (previous) {
      this.finish(previous, 'released')
    }
    try {
      const opened = await opening
      if (hasFinished(stream)) {
        return
      }
      if (!mayRead(device, readerKey, projectKey)) {
        throw new Error('scope_denied')
      }
      if (opened.status !== 'subscribed') {
        const reader = this.ports.find(readerKey)
        const hasNoVersion =
          opened.reason === 'unsupported_version' &&
          reader &&
          !offersPairedVersion(reader, resource, this.ports)
        stream.emit?.({
          type: 'unavailable',
          reason: hasNoVersion ? 'no_paired_version' : opened.reason
        })
        this.finish(stream)
        return
      }
      stream.subscription = opened.subscription
    } catch (error) {
      if (hasFinished(stream)) {
        return
      }
      stream.emit = null
      this.finish(stream)
      throw error
    }
    const grant = this.grantOf(stream, stream.subscription)
    const resumed = resume?.grant === grant
    stream.grant = resumed ? grant : null
    stream.emit?.({
      type: 'ready',
      stream: stream.id,
      projectKey,
      resumed,
      leaseMs: PAIRED_STREAM_LEASE_MS
    })
    this.renew(stream)
    this.flush(stream)
    await stream.finished.promise
  }

  /** Opens the way for the next frame and keeps the stream alive. */
  async acknowledge(device: PairedDevice, id: string, sequence: number): Promise<boolean> {
    const stream = [...this.streams.values()].find((candidate) => candidate.id === id)
    if (!stream?.emit || !isSameDevice(stream.device, device)) {
      return false
    }
    if (sequence > stream.sequence) {
      throw new Error('invalid_sequence')
    }
    // A workspace can move to another project, which the stream's grants say nothing about.
    stream.hasLeftProject = (await this.projectOf(stream.target)) !== stream.projectKey
    if (hasFinished(stream)) {
      return false
    }
    stream.acknowledged = Math.max(stream.acknowledged, sequence)
    this.renew(stream)
    this.flush(stream)
    return !hasFinished(stream)
  }

  release({ deviceId }: PairedDevice, handle: string): void {
    const stream = this.streams.get(JSON.stringify([deviceId, handle]))
    if (stream) {
      this.finish(stream)
    }
  }

  close(): void {
    this.streams.forEach((stream) => this.finish(stream, 'released'))
  }

  private async projectOf({ projectKey, workspace }: Target): Promise<string | null> {
    if (!workspace) {
      return projectKey ?? null
    }
    const identities = await this.catalog?.().catch(() => {
      // The cause could name a path on this host.
      throw new Error('workspace_unavailable')
    })
    const owner = identities ? projectOfWorkspace(workspace, identities) : null
    return !projectKey || projectKey === owner ? owner : null
  }

  /** A device's own disconnected streams make way first. They only save it a snapshot. */
  private makeRoom(deviceId: string): boolean {
    const { perDevice, total } = PAIRED_STREAM_LIMITS
    const own = [...this.streams.values()].filter(({ device }) => device.deviceId === deviceId)
    if (own.length < perDevice && this.streams.size < total) {
      return true
    }
    const spare = own.find(({ emit }) => !emit)
    if (spare) {
      this.finish(spare)
    }
    return Boolean(spare)
  }

  private disconnect(stream: Stream): void {
    if (hasFinished(stream)) {
      return
    }
    stream.emit = null
    stream.finished.resolve()
    if (stream.device.isCurrent()) {
      this.renew(stream)
    } else {
      this.finish(stream)
    }
  }

  private renew(stream: Stream): void {
    clearTimeout(stream.timer)
    stream.timer = setTimeout(() => this.finish(stream, 'released'), PAIRED_STREAM_LEASE_MS)
    stream.timer.unref()
  }

  private flush(stream: Stream): void {
    const { subscription, device } = stream
    if (!subscription || hasFinished(stream)) {
      return
    }
    // An unpaired device learns nothing more, not even what it lost.
    if (!device.isCurrent()) {
      this.finish(stream)
      return
    }
    const isWindowOpen = stream.emit !== null && stream.acknowledged === stream.sequence
    const grant = this.grantOf(stream, subscription)
    if (isWindowOpen && grant !== stream.grant) {
      subscription.restart()
    }
    const frame = isWindowOpen ? subscription.take() : subscription.takeEnding()
    if (frame) {
      this.send(stream, grant, frame)
    }
  }

  private send(stream: Stream, grant: string, frame: ResourceFrame): void {
    const sequence = stream.sequence + 1
    const message: PairedResourceMessage = {
      type: 'frame',
      sequence,
      grant,
      sentAt: Date.now(),
      frame: redactFrame(frame)
    }
    if (Buffer.byteLength(JSON.stringify(message)) > PAIRED_STREAM_LIMITS.frameBytes) {
      stream.emit?.({ type: 'unavailable', reason: 'too_large' })
      this.finish(stream)
      return
    }
    stream.sequence = sequence
    stream.grant = grant
    stream.address = frame.address
    stream.emit?.(message)
    if (frame.kind === 'closed') {
      this.finish(stream)
    }
  }

  /** `released` tells a device that still listens to drop its view. */
  private finish(stream: Stream, reason?: 'released'): void {
    if (hasFinished(stream)) {
      return
    }
    const { device, emit, grant, address } = stream
    if (this.streams.get(stream.slot) === stream) {
      this.streams.delete(stream.slot)
    }
    clearTimeout(stream.timer)
    stream.view.abort()
    if (reason && emit && grant && address && device.isCurrent()) {
      emit({
        type: 'frame',
        sequence: stream.sequence + 1,
        grant,
        sentAt: Date.now(),
        frame: { contract: LIVE_RESOURCE_CONTRACT, address, kind: 'closed', reason }
      })
    }
    emit?.({ type: 'end' })
    stream.emit = null
    stream.finished.resolve()
  }

  /**
   * Everything that decided what the device may see. It only tells whether a held view may continue:
   * the grants themselves are checked before every frame.
   */
  private grantOf({ device, target }: Stream, subscription: LiveResourceSubscription): string {
    const { reader, provider, address, fields } = subscription.grant()
    const grants = currentProjectGrants(this.ports.projectGrants)
    const plugins = [reader, provider].map(({ pluginKey, generation, consentFingerprint }) => [
      pluginKey,
      generation,
      consentFingerprint,
      grants[pluginKey]
    ])
    const terms = [
      [device.deviceId, device.credentialRevision, deviceGrants(device.deviceId, reader.pluginKey)],
      target.workspace,
      plugins,
      resourceIdentity(address),
      address.schema,
      fields
    ]
    return createHmac('sha256', this.grantKey).update(JSON.stringify(terms)).digest('base64url')
  }
}

function hasFinished({ view }: Stream): boolean {
  return view.signal.aborted
}

function mayRead(device: PairedDevice, readerKey: string, projectKey: string): boolean {
  return device.isCurrent() && deviceGrants(device.deviceId, readerKey).includes(projectKey)
}

function isSameDevice(a: PairedDevice, b: PairedDevice): boolean {
  return a.deviceId === b.deviceId && a.credentialRevision === b.credentialRevision
}
