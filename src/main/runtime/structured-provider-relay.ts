import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { AgentSessionOwnerProbe } from '../../shared/agent-session-lease-adjudication'
import {
  restorableAgentSessionRelay,
  type AgentSessionProcessIdentity,
  type AgentSessionRecord
} from '../../shared/agent-session-record'
import { isDaemonTerminalAdmissionClosed } from '../daemon/daemon-installed-admission-fence'
import type { ProviderRelayInfo } from '../daemon/daemon-provider-relay-protocol'
import { inspectProcessSignal } from '../daemon/daemon-process-inspection'
import {
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionRelayAdoptionError
} from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'
import {
  AgentSessionPreSpawnError,
  type StructuredAgentSessionAcquireInput
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { connectProviderRelayChannel } from '../provider-relay/connect-provider-relay-channel'
import type { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { providerRelaySpawnSpec } from '../provider-relay/provider-relay-spawn-spec'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import type { AgentSessionRecordStore } from './agent-session-record-store'

export function desktopOwnsChatRelays(): boolean {
  return process.type === 'browser'
}

function relayChatKey(sessionId: string, spawnToken: string): string {
  return `${sessionId}:${spawnToken}`
}

async function connectKnownRelayDaemon(
  route: { protocolVersion: number; daemonInstance: string },
  clientId?: string
) {
  return connectProviderRelayChannel(route.protocolVersion, clientId, route.daemonInstance)
}

async function listedOwner(
  channel: ProviderRelayChannel,
  sessionId: string,
  process: AgentSessionProcessIdentity
): Promise<ProviderRelayInfo | undefined> {
  const placement = process.relay
  if (!placement || channel.daemonInstance !== placement.daemonInstance) {
    return undefined
  }
  const listing = await channel.list()
  if (listing.daemonInstance !== placement.daemonInstance) {
    throw new Error('Provider relay census came from a different daemon start')
  }
  return listing.relays.find(
    (relay) =>
      relay.relayId === placement.relayId &&
      relay.chatKey === relayChatKey(sessionId, process.spawnToken) &&
      relay.pid === process.pid
  )
}

function providerGroupUnverified(pid: number): boolean {
  return (
    !Number.isSafeInteger(pid) ||
    pid < 2 ||
    pid > 0x7fffffff ||
    inspectProcessSignal(-pid) !== 'missing'
  )
}

function lostRelayOwner(pid: number): AgentSessionOwnerProbe | null {
  // A dead leader does not release a group that still holds descendants.
  return providerGroupUnverified(pid)
    ? { outcome: 'indeterminate', reason: 'lost relay may still own a provider process group' }
    : null
}

/** The inventory includes ended agents whose uncollected output still belongs to the chat. */
export async function probeStructuredProviderRelay(
  record: AgentSessionRecord
): Promise<AgentSessionOwnerProbe | null> {
  const process = record.lease.ownerProcess
  if (!process?.relay || !desktopOwnsChatRelays()) {
    return null
  }
  const channel = await connectKnownRelayDaemon(process.relay)
  if (!channel) {
    return lostRelayOwner(process.pid)
  }
  try {
    return (await listedOwner(channel, record.sessionId, process))
      ? { outcome: 'identity-matched', matchedOn: ['provider-relay'], relay: process.relay }
      : lostRelayOwner(process.pid)
  } finally {
    channel.disconnect()
  }
}

export type StructuredProviderRelayPlacement = {
  channel: ProviderRelayChannel
  relayId: string
  pid: number
  reattaching: boolean
  fromSeq: number
  knownReleasedThrough?: number
  process?: AgentSessionProcessIdentity
  assertAcpOwnerCurrent?: () => void
}

export type OpenStructuredProviderRelay = (
  input: StructuredAgentSessionAcquireInput,
  launch?: ProviderProcessLaunch,
  inheritedEnv?: NodeJS.ProcessEnv
) => Promise<StructuredProviderRelayPlacement | null>

export function openStructuredProviderRelay(
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'transitionHandoff'>,
  { keepAcpPrompt = false }: { keepAcpPrompt?: boolean } = {}
): OpenStructuredProviderRelay {
  return async (input, launch, inheritedEnv) => {
    const { sessionId } = input.identity
    const record = (keepAcpPrompt && input.retainedRelayRecord) || store.getRecord(sessionId)
    const owner = record?.lease.ownerProcess
    if (record && owner?.relay) {
      if (record.lease.runtimeFence !== input.fence || owner.spawnToken !== input.spawnToken) {
        throw new AgentSessionRelayAdoptionError('Provider relay reservation moved before attach')
      }
      const assertAcpOwnerCurrent = keepAcpPrompt
        ? acpRelayOwnerGuard(store, record, input, owner)
        : undefined
      assertAcpOwnerCurrent?.()
      const channel = await connectProviderRelayChannel(
        owner.relay.protocolVersion,
        undefined,
        owner.relay.daemonInstance
      ).catch((error: unknown) => {
        throw new AgentSessionRelayAdoptionError(error)
      })
      if (!channel) {
        throw new AgentSessionRelayAdoptionError('Provider relay is unavailable for adoption')
      }
      try {
        const row = await listedOwner(channel, sessionId, owner)
        if (!row) {
          throw new Error('Provider relay no longer matches the recorded owner')
        }
        if (
          row.requires !== undefined &&
          (!Array.isArray(row.requires) || row.requires.length > 0)
        ) {
          throw new Error('This kept chat needs a newer version of Quirky')
        }
        assertAcpOwnerCurrent?.()
        return {
          channel,
          relayId: row.relayId,
          pid: owner.pid,
          process: owner,
          fromSeq: 0,
          knownReleasedThrough: row.ackedSeq,
          reattaching: true,
          ...(assertAcpOwnerCurrent ? { assertAcpOwnerCurrent } : {})
        }
      } catch (error) {
        channel.disconnect()
        throw new AgentSessionRelayAdoptionError(error)
      }
    }

    if (!launch?.cwd || isDaemonTerminalAdmissionClosed()) {
      return null
    }
    // No relay command was sent: a missing or older host is safe to launch directly on.
    const clientId = randomUUID()
    const channel = await connectProviderRelayChannel(undefined, clientId).catch(() => null)
    if (!channel?.supportsKeptSpawns || (keepAcpPrompt && !channel.supportsAcpPrompt)) {
      channel?.disconnect()
      return null
    }
    let submitted = false
    try {
      const spec = providerRelaySpawnSpec(launch, inheritedEnv)
      spec.exclusiveSessionId = sessionId
      if (keepAcpPrompt) {
        spec.keepAcpPrompt = true
      }
      await store.transitionHandoff(sessionId, (record) => {
        const lease = record.lease
        if (
          lease.runtimeFence !== input.fence ||
          lease.reservedSpawnToken !== input.spawnToken ||
          lease.ownerProcess !== null ||
          lease.claimStatus !== 'reserved' ||
          lease.pendingRelay
        ) {
          throw new Error('Provider relay reservation moved before launch')
        }
        return {
          ...record,
          lease: {
            ...lease,
            pendingRelay: {
              protocolVersion: channel.protocolVersion,
              daemonInstance: channel.daemonInstance,
              clientId
            }
          }
        }
      })
      input.signal?.throwIfAborted()
      submitted = true
      const result = await channel.spawn(
        spec,
        relayChatKey(sessionId, input.spawnToken),
        input.signal
      )
      if ('refused' in result) {
        await store.transitionHandoff(sessionId, (record) => {
          if (
            record.lease.runtimeFence !== input.fence ||
            record.lease.reservedSpawnToken !== input.spawnToken
          ) {
            throw new Error('Provider relay reservation moved after refusal')
          }
          return { ...record, lease: { ...record.lease, pendingRelay: undefined } }
        })
        channel.disconnect()
        return null
      }
      if ('spawnError' in result) {
        throw Object.assign(new Error(result.spawnError.message), { code: result.spawnError.code })
      }
      if (result.daemonInstance !== channel.daemonInstance) {
        throw new Error('Provider relay spawn came from a different daemon start')
      }
      return { channel, relayId: result.relayId, pid: result.pid, fromSeq: 0, reattaching: false }
    } catch (error) {
      // A timed-out or disconnected reply is not proof the agent never started.
      channel.disconnect()
      throw submitted
        ? new AgentSessionAcquisitionExitUnprovenError(error)
        : new AgentSessionPreSpawnError(error)
    }
  }
}

function acpRelayOwnerGuard(
  store: Pick<AgentSessionRecordStore, 'getRecord'>,
  record: AgentSessionRecord,
  input: StructuredAgentSessionAcquireInput,
  owner: AgentSessionProcessIdentity
): () => void {
  const { identity, fence, spawnToken } = input
  const head = record.providerHandleChain.at(-1)
  const { runtime: _runtime, ...process } = owner
  return () => {
    const latest = store.getRecord(identity.sessionId)
    const current = latest?.lease.ownerProcess
    if (
      !latest ||
      !current ||
      owner.hostId !== identity.hostId ||
      latest.location.executionHostId !== identity.hostId ||
      latest.location.workspaceId !== identity.workspaceId ||
      latest.provider !== identity.agent ||
      latest.lease.runtimeFence !== fence ||
      latest.lease.reservedSpawnToken !== spawnToken ||
      !restorableAgentSessionRelay(latest) ||
      !head ||
      !isDeepStrictEqual(identity.providerHandle, head.handle) ||
      !isDeepStrictEqual(latest.providerHandleChain.at(-1), head) ||
      latest.permissionMode !== record.permissionMode ||
      (record.permissionMode === 'auto' && latest.options?.model !== record.options?.model)
    ) {
      throw new AgentSessionRelayAdoptionError('The kept ACP owner or permission intent changed')
    }
    const { runtime: _currentRuntime, ...currentProcess } = current
    if (!isDeepStrictEqual(currentProcess, process)) {
      throw new AgentSessionRelayAdoptionError('The kept ACP process identity changed')
    }
  }
}

/** Reconciles a spawn with no committed conversation. No work could have been handed to it. */
export async function probeIncompleteProviderRelay(
  record: AgentSessionRecord,
  stop = false
): Promise<AgentSessionOwnerProbe | null> {
  const { lease } = record
  const owner = lease.ownerProcess
  const route =
    lease.pendingRelay ?? (!restorableAgentSessionRelay(record) ? owner?.relay : undefined)
  if (!route || !lease.reservedSpawnToken || !desktopOwnsChatRelays()) {
    return null
  }
  // Replacing an unconfirmed launch's control connection fences its old requests before census.
  const channel = await connectKnownRelayDaemon(
    route,
    stop ? lease.pendingRelay?.clientId : undefined
  )
  if (!channel) {
    return null
  }
  const unknown: AgentSessionOwnerProbe = {
    outcome: 'indeterminate',
    reason: 'relay launch is unresolved'
  }
  try {
    const chatKey = relayChatKey(record.sessionId, lease.reservedSpawnToken)
    let listing = await channel.list()
    if (listing.daemonInstance !== route.daemonInstance) {
      return unknown
    }
    const row = listing.relays.find((relay) => relay.chatKey === chatKey)
    if (row) {
      if (!stop || (owner && (row.relayId !== owner.relay?.relayId || row.pid !== owner.pid))) {
        return unknown
      }
      await channel.close(row.relayId)
      listing = await channel.list()
      if (
        listing.daemonInstance !== route.daemonInstance ||
        listing.relays.some((relay) => relay.relayId === row.relayId) ||
        listing.pendingChatKeys?.includes(chatKey) ||
        (row.pid !== null && providerGroupUnverified(row.pid))
      ) {
        return unknown
      }
      return owner ? { outcome: 'exit-observed' } : { outcome: 'reservation-unused' }
    }
    if (stop && !owner && listing.pendingChatKeys && !listing.pendingChatKeys.includes(chatKey)) {
      return { outcome: 'reservation-unused' }
    }
    return owner ? null : unknown
  } finally {
    channel.disconnect()
  }
}
