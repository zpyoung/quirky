// One live peer session per lead chat and peer. The record store is the registry: a peer is the
// record whose `peerOf` names the lead and the peer's key and has not been retired, read fresh at
// every decision so a Start fresh is never undone by a stale copy.

import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { isLivePeer, type AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import { runKeyedSerializedOperation } from '../../cli/keyed-promise-queue'

export type PeerSessionStore = {
  getRecord(sessionId: string): AgentSessionRecord | null
  listRecords(): AgentSessionRecord[]
  /** A read-modify-write of one record under the store's serialization. */
  transitionHandoff(
    sessionId: string,
    transition: (record: AgentSessionRecord) => AgentSessionRecord
  ): Promise<AgentSessionRecord>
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
  findLive(leadSessionId: string, peerKey: string): AgentSessionRecord | null {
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
  livePeers(leadSessionId: string): AgentSessionRecord[] {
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

  /** Ends the peer's session so the next consult starts a new one. */
  async retire(sessionId: string): Promise<void> {
    const record = this.deps.store.getRecord(sessionId)
    if (!isLivePeer(record?.peerOf)) {
      return
    }
    await this.deps.store.transitionHandoff(sessionId, (current) =>
      current.peerOf
        ? {
            ...current,
            peerOf: { ...current.peerOf, retiredAt: this.deps.now() }
          }
        : current
    )
    await this.deps.closeChild(sessionId)
  }

  /** Ends every live peer session of a lead. */
  async retireAll(leadSessionId: string): Promise<void> {
    for (const record of this.livePeers(leadSessionId)) {
      await this.retire(record.sessionId)
    }
  }

  /** Where the peer's next catch-up starts. */
  async setLastContextItemId(sessionId: string, itemId: string | null): Promise<void> {
    if (!isLivePeer(this.deps.store.getRecord(sessionId)?.peerOf)) {
      return
    }
    await this.deps.store.transitionHandoff(sessionId, (current) =>
      current.peerOf
        ? {
            ...current,
            peerOf: { ...current.peerOf, lastContextItemId: itemId }
          }
        : current
    )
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
      await this.retire(live.sessionId)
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
      retiredAt: null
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

  private newestRetired(leadSessionId: string, peerKey: string): AgentSessionRecord | null {
    let newest: AgentSessionRecord | null = null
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
