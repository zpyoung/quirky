// One live peer session per lead chat and peer. The record store is the registry: a peer is the
// record whose `peerOf` names the lead and the peer's key and has not been retired, read fresh at
// every decision so a Start fresh is never undone by a stale copy.

import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionDebate } from '../../../shared/consult/consult-debate-state'

/** What consults read of a session record. */
export type ConsultRecord = Pick<
  AgentSessionRecord,
  | 'sessionId'
  | 'provider'
  | 'location'
  | 'peerOf'
  | 'conversationName'
  | 'debate'
  | 'options'
  | 'launchBounds'
>
import { isLivePeer, type AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import { runKeyedSerializedOperation } from '../../cli/keyed-promise-queue'

export type PeerSessionStore = {
  getRecord(sessionId: string): ConsultRecord | null
  listRecords(): ConsultRecord[]
  /** Rewrites a peer record's `peerOf` under the store's serialization. */
  updatePeerOf(
    sessionId: string,
    update: (peerOf: AgentSessionPeerOf) => AgentSessionPeerOf
  ): Promise<void>
  /** Sets or, with undefined, clears a lead record's `debate` under the store's serialization. */
  updateDebate(sessionId: string, debate: AgentSessionDebate | undefined): Promise<void>
}

export type PeerSessionCreate = (input: {
  leadSessionId: string
  /** Where the lead runs; the peer runs there too. */
  workspaceId: string
  peer: ResolvedPeer
  effort: string | null
  peerOf: AgentSessionPeerOf
}) => Promise<{ ok: true; sessionId: string } | { ok: false; detail: string }>

export type PeerSessionRegistryDeps = {
  store: PeerSessionStore
  create: PeerSessionCreate
  /** Stops the peer's agent; its record and journal stay for the cards that name it. */
  closeChild: (sessionId: string) => Promise<void>
  harnessVersion?: (agent: ResolvedPeer['agent']) => string | null
  now: () => number
}

export type AcquiredPeerSession = {
  sessionId: string
  peerOf: AgentSessionPeerOf
  /** The model the previous session for this peer ran, when this one is new and runs another. */
  modelChangedFrom: string | null
}

export class PeerSessionRegistry {
  // Per lead and peer, so a fan-out and a follow-up never race to create two sessions.
  private readonly acquiring = new Map<string, Promise<void>>()

  constructor(private readonly deps: PeerSessionRegistryDeps) {}

  /** The live peer session for this lead and peer, if any. */
  findLive(leadSessionId: string, peerKey: string): ConsultRecord | null {
    return (
      this.deps.store
        .listRecords()
        .find(
          (record) =>
            isLivePeer(record.peerOf) &&
            record.peerOf.leadSessionId === leadSessionId &&
            record.peerOf.peerKey === peerKey
        ) ?? null
    )
  }

  /** Every live peer session of a lead. */
  livePeers(leadSessionId: string): ConsultRecord[] {
    return this.deps.store
      .listRecords()
      .filter(
        (record) => isLivePeer(record.peerOf) && record.peerOf.leadSessionId === leadSessionId
      )
  }

  /** The live session for the peer, or a new one. `fresh` retires the live one first. */
  acquire(
    leadSessionId: string,
    peer: ResolvedPeer,
    options: { fresh: boolean; effort: string | null }
  ): Promise<{ ok: true; session: AcquiredPeerSession } | { ok: false; detail: string }> {
    return runKeyedSerializedOperation(this.acquiring, `${leadSessionId}\u0000${peer.key}`, () =>
      this.acquireNow(leadSessionId, peer, options)
    )
  }

  /** Ends the peer's session so the next consult starts a new one. Serialized with `acquire`, so
   *  no brief reaches the session between its child stopping and its retirement. */
  retire(sessionId: string): Promise<void> {
    const peerOf = this.deps.store.getRecord(sessionId)?.peerOf
    if (!isLivePeer(peerOf)) {
      return Promise.resolve()
    }
    return runKeyedSerializedOperation(
      this.acquiring,
      `${peerOf.leadSessionId}\u0000${peerOf.peerKey}`,
      () => this.retireNow(sessionId)
    )
  }

  /** Ends every live peer session of a lead. */
  async retireAll(leadSessionId: string): Promise<void> {
    for (const record of this.livePeers(leadSessionId)) {
      await this.retire(record.sessionId)
    }
  }

  /** Where the peer's next catch-up starts. */
  /** A card's peer as its turn ran: the effort its session resolved where it named none, and the
   *  harness version a launch probed after the session was founded. */
  ranPeer(peer: AgentSessionPeerOf['peer'], sessionId: string | null): AgentSessionPeerOf['peer'] {
    const ranEffort =
      sessionId === null ? undefined : this.deps.store.getRecord(sessionId)?.options?.effort
    return {
      ...peer,
      effort: peer.effort ?? ranEffort ?? null,
      harnessVersion: peer.harnessVersion ?? this.deps.harnessVersion?.(peer.agent) ?? null
    }
  }

  async setLastContextItemId(sessionId: string, itemId: string | null): Promise<void> {
    if (!isLivePeer(this.deps.store.getRecord(sessionId)?.peerOf)) {
      return
    }
    await this.deps.store.updatePeerOf(sessionId, (peerOf) => ({
      ...peerOf,
      lastContextItemId: itemId
    }))
  }

  private async acquireNow(
    leadSessionId: string,
    peer: ResolvedPeer,
    options: { fresh: boolean; effort: string | null }
  ): Promise<{ ok: true; session: AcquiredPeerSession } | { ok: false; detail: string }> {
    const live = this.findLive(leadSessionId, peer.key)
    if (live?.peerOf && !options.fresh) {
      return {
        ok: true,
        session: {
          sessionId: live.sessionId,
          peerOf: live.peerOf,
          modelChangedFrom: null
        }
      }
    }
    if (live) {
      await this.retireNow(live.sessionId)
    }
    const lead = this.deps.store.getRecord(leadSessionId)
    if (!lead) {
      return { ok: false, detail: 'The chat no longer exists.' }
    }
    const effort = options.effort ?? peer.effort
    const peerOf: AgentSessionPeerOf = {
      leadSessionId,
      peerKey: peer.key,
      peer: {
        name: peer.name,
        agent: peer.agent,
        model: peer.model,
        effort,
        color: peer.color,
        harnessVersion: this.deps.harnessVersion?.(peer.agent) ?? null
      },
      lastContextItemId: null,
      retiredAt: null,
      ...(peer.task ? { task: peer.task } : {})
    }
    const created = await this.deps.create({
      leadSessionId,
      workspaceId: lead.location.workspaceId,
      peer,
      effort,
      peerOf
    })
    if (!created.ok) {
      return created
    }
    const previousModel = this.newestRetired(leadSessionId, peer.key)?.peerOf?.peer.model ?? null
    return {
      ok: true,
      session: {
        sessionId: created.sessionId,
        peerOf,
        modelChangedFrom:
          previousModel !== null && previousModel !== peer.model ? previousModel : null
      }
    }
  }

  // the child stops first: a retired record with a running child would be a peer no one can stop
  private async retireNow(sessionId: string): Promise<void> {
    if (!isLivePeer(this.deps.store.getRecord(sessionId)?.peerOf)) {
      return
    }
    await this.deps.closeChild(sessionId)
    await this.deps.store.updatePeerOf(sessionId, (peerOf) => ({
      ...peerOf,
      retiredAt: this.deps.now()
    }))
  }

  private newestRetired(leadSessionId: string, peerKey: string): ConsultRecord | null {
    let newest: ConsultRecord | null = null
    for (const record of this.deps.store.listRecords()) {
      const peerOf = record.peerOf
      if (
        peerOf?.retiredAt != null &&
        peerOf.leadSessionId === leadSessionId &&
        peerOf.peerKey === peerKey &&
        (newest?.peerOf?.retiredAt ?? Number.NEGATIVE_INFINITY) < peerOf.retiredAt
      ) {
        newest = record
      }
    }
    return newest
  }
}
