import { randomUUID } from 'node:crypto'
import type { AgentSessionOwnerProbe } from '../../shared/agent-session-lease-adjudication'
import {
  restorableAgentSessionRelay,
  type AgentSessionProcessIdentity,
  type AgentSessionRecord
} from '../../shared/agent-session-record'
import { isLimitedAgentSession } from '../../shared/agent-session-launch-bounds'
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
import { PROVIDER_SUPERVISOR_MAX_STOP_MS } from '../provider-process/provider-process-supervisor'
import type { AgentSessionRecordStore } from './agent-session-record-store'
import type { DeclaredProgramStart } from './structured-agent-declared-launch-check'

/** A dying daemon leaves each agent to its supervisor, which notices and then runs its own stop. */
const LOST_RELAY_EXIT_WAIT_MS = PROVIDER_SUPERVISOR_MAX_STOP_MS + 2_000
const LOST_RELAY_EXIT_POLL_MS = 100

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
}

async function closeLostRelay({
  channel: lost,
  relayId,
  pid
}: StructuredProviderRelayPlacement): Promise<void> {
  const channel = await connectKnownRelayDaemon(lost)
  if (!channel) {
    return
  }
  try {
    const { relays } = await channel.list()
    if (relays.some((relay) => relay.relayId === relayId && relay.pid === pid)) {
      await channel.close(relayId)
    }
  } finally {
    channel.disconnect()
  }
}

/** Ends an agent whose relay connection was lost. True only once its process group is gone. */
export async function proveLostProviderRelayExit(
  placement: StructuredProviderRelayPlacement
): Promise<boolean> {
  // A replaced or unreachable daemon can't answer for the agent; its process group still can.
  await closeLostRelay(placement).catch(() => {})
  for (let waited = 0; providerGroupUnverified(placement.pid); waited += LOST_RELAY_EXIT_POLL_MS) {
    if (waited >= LOST_RELAY_EXIT_WAIT_MS) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, LOST_RELAY_EXIT_POLL_MS))
  }
  return true
}

export type OpenStructuredProviderRelay = (
  input: StructuredAgentSessionAcquireInput,
  launch?: ProviderProcessLaunch,
  inheritedEnv?: NodeJS.ProcessEnv,
  /** A plugin program's gate, which the daemon's spawn goes through. */
  start?: DeclaredProgramStart
) => Promise<StructuredProviderRelayPlacement | null>

export function openStructuredProviderRelay(
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'transitionHandoff'>,
  { keepAcpPrompt = false }: { keepAcpPrompt?: boolean } = {}
): OpenStructuredProviderRelay {
  return async (input, launch, inheritedEnv, start) => {
    const { sessionId } = input.identity
    const lease = store.getRecord(sessionId)?.lease
    const owner = lease?.ownerProcess
    if (owner?.relay) {
      if (lease?.runtimeFence !== input.fence || owner.spawnToken !== input.spawnToken) {
        throw new AgentSessionRelayAdoptionError('Provider relay reservation moved before attach')
      }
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
        return {
          channel,
          relayId: row.relayId,
          pid: owner.pid,
          process: owner,
          fromSeq: 0,
          knownReleasedThrough: row.ackedSeq,
          reattaching: true
        }
      } catch (error) {
        channel.disconnect()
        throw new AgentSessionRelayAdoptionError(error)
      }
    }

    const record = store.getRecord(sessionId)
    // A limited chat stops with the app: in the background no clock would watch it.
    if (
      !launch?.cwd ||
      isDaemonTerminalAdmissionClosed() ||
      (record && isLimitedAgentSession(record))
    ) {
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
      const spawn = () => {
        input.signal?.throwIfAborted()
        submitted = true
        return channel.spawn(spec, relayChatKey(sessionId, input.spawnToken), input.signal)
      }
      const result = start ? await start(spec.command, spawn) : await spawn()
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
