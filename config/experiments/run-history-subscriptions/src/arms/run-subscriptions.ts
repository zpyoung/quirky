import type { FrameCodec, FrameSource, ProjectFrames } from './frame-codec.ts'
import type { CreateDelivery, FrameDelivery } from './frame-delivery.ts'
import { RunProjection } from './run-projection.ts'
import {
  requireGrant,
  type ArmHost,
  type ObserverLink,
  type ObserverRequest,
  type RunObserver,
  type SubscriptionArm
} from './subscription-arm.ts'

type Connection = { source: FrameSource; delivery: FrameDelivery }

type LiveProject = {
  projection: RunProjection
  frames: ProjectFrames
  connections: Set<Connection>
}

/** The host every push arm shares. An arm chooses how frames are made and how they are paced. */
export class RunSubscriptions implements SubscriptionArm {
  readonly queueLimit: number
  readonly #projects = new Map<string, LiveProject>()
  #epochs = 0

  constructor(
    private readonly host: ArmHost,
    private readonly codec: FrameCodec,
    private readonly createDelivery: CreateDelivery
  ) {
    this.queueLimit = codec.queueLimit + 2
  }

  observe(request: ObserverRequest): RunObserver {
    let target = this.codec.target()
    let connection: Connection | null = null
    const disconnect = () => {
      if (connection) {
        this.#close(request, connection)
        connection = null
      }
    }
    return {
      connect: (link) => {
        requireGrant(this.host, request)
        const live = this.#project(request.projectKey)
        live.projection.holdDetail(request.selectedRunId)
        const source = live.frames.open(request.selectedRunId, target.cursor())
        const delivery = this.createDelivery(() =>
          this.#send(request, link, source, target.receive)
        )
        connection = { source, delivery }
        live.connections.add(connection)
        delivery.notify()
      },
      disconnect,
      revoke: () => {
        disconnect()
        target = this.codec.target()
      },
      view: () => target.view(),
      queued: () => (connection ? connection.delivery.queued() + connection.source.queued() : 0)
    }
  }

  committed(commit: { projectKey: string; runId: string; sequence: number }): void {
    const live = this.#projects.get(commit.projectKey)
    const change = live?.projection.apply(commit)
    if (!live || !change) {
      return
    }
    live.frames.changed(change)
    for (const { delivery } of live.connections) {
      delivery.notify()
    }
  }

  expireCursors(projectKey: string): void {
    this.#projects.get(projectKey)?.frames.expireCursors()
  }

  retained(): number {
    let connections = 0
    for (const live of this.#projects.values()) {
      connections += live.connections.size
    }
    return this.#projects.size + connections
  }

  async #send(
    request: ObserverRequest,
    link: ObserverLink,
    source: FrameSource,
    receive: (payload: string) => number
  ): Promise<void> {
    if (!link.open || !this.host.granted(request.observerId, request.projectKey)) {
      return
    }
    const frame = link.work(() => source.next())
    if (frame !== null && (await link.transmit(frame))) {
      await link.render(() => receive(frame))
      await link.acknowledge()
    }
  }

  #project(projectKey: string): LiveProject {
    const existing = this.#projects.get(projectKey)
    if (existing) {
      return existing
    }
    this.#epochs += 1
    const projection = new RunProjection(this.host.reads, projectKey, `epoch-${this.#epochs}`)
    const live = {
      projection,
      frames: this.codec.project(projection),
      connections: new Set<Connection>()
    }
    this.#projects.set(projectKey, live)
    return live
  }

  #close(request: ObserverRequest, connection: Connection): void {
    connection.delivery.close()
    connection.source.close()
    const live = this.#projects.get(request.projectKey)
    if (live) {
      live.projection.releaseDetail(request.selectedRunId)
      live.connections.delete(connection)
      if (live.connections.size === 0) {
        this.#projects.delete(request.projectKey)
      }
    }
  }
}
