import type { RunObserver } from '../arms/subscription-arm.ts'
import type { LinkMeter, SimulatedLink } from './observer-link.ts'
import type { ObserverDefinition } from './observers.ts'

/** When each change of a project was committed, and what serving it cost the host at once. */
export type CommitLogEntry = { at: number; runId: string; hostMs: number }

export type ObserverMeasurement = {
  observerId: string
  audience: ObserverDefinition['audience']
  downlinkBytes: number
  uplinkBytes: number
  largestPayloadBytes: number
  refreshes: number
  firstViewMs: number | null
  /** Everything received up to the first view, which is mostly the opening snapshot. */
  firstViewBytes: number | null
  reconnectMs: number | null
  latenciesMs: number[]
  changesCovered: number
  /** Revisions this observer never showed because a newer one replaced them first. */
  revisionsSkipped: number
}

/** Attributes every render to the changes it first shows. */
export class ObserverRecord implements LinkMeter {
  link: SimulatedLink | null = null
  sendsAfterClose = 0
  leaked: string | null = null
  readonly measurement: ObserverMeasurement
  #shownThrough = 0
  #connectedAt = 0
  #reconnectTarget: number | null = null

  constructor(
    readonly definition: ObserverDefinition,
    readonly observer: RunObserver,
    private readonly commits: CommitLogEntry[],
    private readonly now: () => number,
    /** Set while checking isolation: text no payload to this observer may contain. */
    private readonly forbidden: string | null,
    /** Set for an arm that keeps only this run current, so no other change counts as shown. */
    private readonly followedRunId: string | null
  ) {
    this.measurement = {
      observerId: definition.observerId,
      audience: definition.audience,
      downlinkBytes: 0,
      uplinkBytes: 0,
      largestPayloadBytes: 0,
      refreshes: 0,
      firstViewMs: null,
      firstViewBytes: null,
      reconnectMs: null,
      latenciesMs: [],
      changesCovered: 0,
      revisionsSkipped: 0
    }
  }

  connected(link: SimulatedLink, reconnecting: boolean): void {
    this.link = link
    this.#connectedAt = this.now()
    this.#reconnectTarget = reconnecting
      ? this.commits.findLastIndex((commit) => this.#follows(commit)) + 1
      : null
  }

  disconnected(): void {
    this.link?.close()
    this.link = null
  }

  downloaded(payload: string, bytes: number): void {
    this.measurement.downlinkBytes += bytes
    this.measurement.largestPayloadBytes = Math.max(this.measurement.largestPayloadBytes, bytes)
    if (this.forbidden !== null && payload.includes(this.forbidden)) {
      this.leaked = payload.slice(0, 200)
    }
  }

  uploaded(bytes: number): void {
    this.measurement.uplinkBytes += bytes
  }

  sentAfterClose(): void {
    this.sendsAfterClose += 1
  }

  rendered(sequence: number, computeMs: number): void {
    const { measurement } = this
    const now = this.now()
    measurement.refreshes += 1
    measurement.firstViewMs ??= now + computeMs
    measurement.firstViewBytes ??= measurement.downlinkBytes
    if (this.#reconnectTarget !== null && sequence >= this.#reconnectTarget) {
      measurement.reconnectMs = now - this.#connectedAt + computeMs
      this.#reconnectTarget = null
    }
    if (sequence <= this.#shownThrough) {
      return
    }
    const shown = this.commits
      .slice(this.#shownThrough, sequence)
      .filter((commit) => this.#follows(commit))
    this.#shownThrough = sequence
    measurement.changesCovered += shown.length
    measurement.revisionsSkipped += shown.length - new Set(shown.map((commit) => commit.runId)).size
    for (const commit of shown) {
      // Changes made while this observer was away count towards its reconnect time.
      if (commit.at >= this.#connectedAt) {
        measurement.latenciesMs.push(now - commit.at + commit.hostMs + computeMs)
      }
    }
  }

  #follows({ runId }: CommitLogEntry): boolean {
    return this.followedRunId === null || runId === this.followedRunId
  }
}
