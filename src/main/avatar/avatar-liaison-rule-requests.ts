import { randomUUID } from 'node:crypto'
import type { AvatarRule } from '../../shared/avatar/avatar-types'
import type { AvatarLiaisonRulesRequest } from '../../shared/rpc-contract/avatar-params'
import type { AvatarPresenceLease } from './avatar-hold'

const RULE_READ_TIMEOUT_MS = 2_000
const MAX_PENDING_READS = 64
const NO_RULES: readonly AvatarRule[] = []

type SendRequest = (request: AvatarLiaisonRulesRequest) => void

type PendingRead = {
  deviceId: string
  send: SendRequest
  lease: AvatarPresenceLease
  finish(rules: readonly AvatarRule[]): void
}

/** Only a live avatar can answer a request, and each answer is usable once. */
export class AvatarLiaisonRuleRequests {
  private readonly peers = new Map<string, Set<SendRequest>>()
  private readonly pending = new Map<string, PendingRead>()

  constructor(private readonly liveLease: () => AvatarPresenceLease | null) {}

  subscribe(deviceId: string, send: SendRequest): () => void {
    const peers = this.peers.get(deviceId) ?? new Set<SendRequest>()
    peers.add(send)
    this.peers.set(deviceId, peers)
    return () => {
      peers.delete(send)
      if (peers.size === 0) {
        this.peers.delete(deviceId)
      }
      for (const read of this.pending.values()) {
        if (read.send === send) {
          read.finish(NO_RULES)
        }
      }
    }
  }

  read(workstreamId: string, precedentId?: string): Promise<readonly AvatarRule[]> {
    const lease = this.liveLease()
    const deviceId = lease?.holderDeviceId
    const send =
      deviceId === undefined ? undefined : this.peers.get(deviceId)?.values().next().value
    if (
      lease === null ||
      deviceId === undefined ||
      send === undefined ||
      this.pending.size >= MAX_PENDING_READS
    ) {
      return Promise.resolve(NO_RULES)
    }
    const requestId = randomUUID()
    const { promise, resolve } = Promise.withResolvers<readonly AvatarRule[]>()
    const timeout = setTimeout(() => finish(NO_RULES), RULE_READ_TIMEOUT_MS)
    timeout.unref()
    const finish = (rules: readonly AvatarRule[]): void => {
      clearTimeout(timeout)
      this.pending.delete(requestId)
      resolve(rules)
    }
    this.pending.set(requestId, { deviceId, lease, send, finish })
    try {
      send({
        kind: 'liaison-rules',
        requestId,
        workstreamId,
        ...(precedentId === undefined ? {} : { precedentId })
      })
    } catch {
      finish(NO_RULES)
    }
    return promise
  }

  reply(deviceId: string, requestId: string, rules: readonly AvatarRule[]): void {
    const pending = this.pending.get(requestId)
    const live = this.liveLease()
    if (
      pending?.deviceId === deviceId &&
      live?.holderDeviceId === deviceId &&
      live.avatarHostId === pending.lease.avatarHostId &&
      live.expiresAt === pending.lease.expiresAt
    ) {
      pending.finish(rules)
    }
  }
}
