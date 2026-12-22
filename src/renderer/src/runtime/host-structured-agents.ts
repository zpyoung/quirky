import {
  AGENT_SESSION_AGENTS_METHOD,
  decodeAgentSessionAgentsResult,
  type AgentSessionRegisteredAgent
} from '../../../shared/agent-session-registered-agents'
import { parseExecutionHostId } from '../../../shared/execution-host'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import { runtimeHostContactForEntry } from '../../../shared/runtime-host-contact'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import {
  forgetHostPluginAgents,
  recordHostPluginAgents,
  resetPluginAgentDirectoryForTests
} from '@/lib/plugin-agent-directory'
import { useAppStore } from '@/store'
import { ensureLocalRuntimeCapabilities } from './local-runtime-capabilities'
import { callRuntimeRpc } from './runtime-rpc-client'

/**
 * The structured agents each host registered, as `agentSession.agents` listed them: the one cache
 * every renderer reader asks. Only a host advertising the registered-agents capability is asked;
 * a host that was not, or has not answered, offers only the agents every build ships.
 *
 * Keyed by execution host id and stamped with the runtime instance that answered, so a host that
 * restarted (and may register different agents) reads as unlearned until it answers again.
 */

type HostAgentsEntry = {
  /** The paired host's runtime id when it answered; null for the local runtime, which lives as
   *  long as this renderer's main process. */
  runtimeId: string | null
  agents: readonly AgentSessionRegisteredAgent[]
  /** `rosterStamp` when this list was asked for. */
  stamp: string
}

type FailedRead = { attempts: number; retry?: ReturnType<typeof setTimeout> }

const RETRY_FIRST_DELAY_MS = 1_000
const RETRY_MAX_DELAY_MS = 60_000

export type HostStructuredAgentsStatuses = ReadonlyMap<string, RuntimeEnvironmentStatus> | undefined

const entries = new Map<string, HostAgentsEntry>()
const inflight = new Map<string, Promise<void>>()
/** Host runtimes whose last read failed, keyed like `inflight`, with their next try. */
const failed = new Map<string, FailedRead>()
/** The latest roster revision each host runtime announced, keyed like `inflight`. */
const rosterRevisions = new Map<string, number>()
/** How often each host runtime's announcements may have been missed, keyed like `inflight`. */
const missedAnnouncements = new Map<string, number>()
const listeners = new Set<() => void>()
let version = 0

function publish(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

/** Changes whenever any host's list does; a React snapshot for `subscribeHostStructuredAgents`. */
export function hostStructuredAgentsVersion(): number {
  return version
}

/** The runtime instance a host's list must come from: null locally, undefined when unknown. */
function currentRuntimeId(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): string | null | undefined {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind === 'local') {
    return null
  }
  if (host?.kind !== 'runtime') {
    return undefined
  }
  return lastVerifiedRuntimeStatus(statuses?.get(host.environmentId))?.runtimeId
}

/** The agents a host's given runtime listed; undefined when that runtime has not answered. */
export function readHostStructuredAgentsForRuntime(
  executionHostId: string,
  runtimeId: string | null | undefined
): readonly AgentSessionRegisteredAgent[] | undefined {
  const entry = entries.get(executionHostId)
  return entry && runtimeId !== undefined && entry.runtimeId === runtimeId
    ? entry.agents
    : undefined
}

/** Whether the given runtime's last agents read failed, as opposed to not having answered yet. */
export function hostStructuredAgentsReadFailed(
  executionHostId: string,
  runtimeId: string | null
): boolean {
  return failed.has(hostRuntimeKey(executionHostId, runtimeId))
}

/** The agents this host listed, or undefined when none were learned from its current runtime. */
export function readHostStructuredAgents(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): readonly AgentSessionRegisteredAgent[] | undefined {
  return readHostStructuredAgentsForRuntime(
    executionHostId,
    currentRuntimeId(executionHostId, statuses)
  )
}

/** What a host runtime's list must have been asked after to be current. */
function rosterStamp(key: string): string {
  return `${rosterRevisions.get(key) ?? ''}:${missedAnnouncements.get(key) ?? 0}`
}

/** Whether this runtime's list was read at the latest roster revision it announced. */
function isCurrentList(executionHostId: string, runtimeId: string | null): boolean {
  const entry = entries.get(executionHostId)
  return (
    entry?.runtimeId === runtimeId &&
    entry.stamp === rosterStamp(hostRuntimeKey(executionHostId, runtimeId))
  )
}

export function hostIsConnected(executionHostId: string, runtimeId: string | null): boolean {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind !== 'runtime') {
    return host?.kind === 'local'
  }
  const contact = runtimeHostContactForEntry(
    useAppStore.getState().runtimeStatusByEnvironmentId.get(host.environmentId)
  )
  return contact.verdict === 'live' && contact.status.runtimeId === runtimeId
}

export function hostRetryDelayMs(attempts: number): number {
  return Math.min(RETRY_FIRST_DELAY_MS * 2 ** (attempts - 1), RETRY_MAX_DELAY_MS)
}

/** Asks a host for its agents unless its current runtime already answered at its latest roster
 *  revision. Never rejects: a failed read keeps what was known, and is tried again with backoff
 *  while the host is connected. */
export function loadHostStructuredAgents(
  executionHostId: string,
  hostCapabilities: readonly string[] | null | undefined,
  runtimeId: string | null
): Promise<void> {
  const host = parseExecutionHostId(executionHostId)
  const key = hostRuntimeKey(executionHostId, runtimeId)
  const asked = rosterStamp(key)
  if (
    (host?.kind !== 'local' && host?.kind !== 'runtime') ||
    !hostCapabilities?.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY) ||
    isCurrentList(executionHostId, runtimeId)
  ) {
    return Promise.resolve()
  }
  const pending = inflight.get(key)
  if (pending) {
    return pending
  }
  clearTimeout(failed.get(key)?.retry)
  const read = callRuntimeRpc<unknown>(
    host.kind === 'local'
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: host.environmentId },
    AGENT_SESSION_AGENTS_METHOD,
    {},
    runtimeId === null ? {} : { expectedEnvironmentRuntimeId: runtimeId }
  )
    .then((result) => {
      const agents = decodeAgentSessionAgentsResult(result)
      if (!agents) {
        throw new Error('Invalid registered-agent response')
      }
      failed.delete(key)
      entries.set(executionHostId, { runtimeId, agents, stamp: asked })
      recordHostPluginAgents(executionHostId, agents)
      publish()
    })
    .catch((error: unknown) => {
      console.warn('[native-chat] could not read the host structured agents', error)
      const attempts = (failed.get(key)?.attempts ?? 0) + 1
      const retry = setTimeout(() => {
        // Regained contact is a status change, which asks again by itself.
        if (hostIsConnected(executionHostId, runtimeId)) {
          void loadHostStructuredAgents(executionHostId, hostCapabilities, runtimeId)
        }
      }, hostRetryDelayMs(attempts))
      failed.set(key, { attempts, retry })
      publish()
    })
    .finally(() => {
      inflight.delete(key)
    })
    // A change announced while this read was out may not be in its answer.
    .then(() =>
      rosterStamp(key) !== asked
        ? loadHostStructuredAgents(executionHostId, hostCapabilities, runtimeId)
        : undefined
    )
  inflight.set(key, read)
  return read
}

/** Records the roster revision a host announced, and reads its agents unless that revision has
 *  been read. */
export function noteHostStructuredAgentsRevision(
  executionHostId: string,
  hostCapabilities: readonly string[] | null | undefined,
  runtimeId: string | null,
  revision: number
): Promise<void> {
  rosterRevisions.set(hostRuntimeKey(executionHostId, runtimeId), revision)
  return loadHostStructuredAgents(executionHostId, hostCapabilities, runtimeId)
}

/** Has the next read of this runtime's agents ask again, whatever revision it last answered at. */
export function markHostStructuredAgentsMissed(
  executionHostId: string,
  runtimeId: string | null
): void {
  const key = hostRuntimeKey(executionHostId, runtimeId)
  missedAnnouncements.set(key, (missedAnnouncements.get(key) ?? 0) + 1)
}

/** Asks a host again when a launch found its agents unlearned. The startup read runs once per
 *  runtime, so without this a read that failed, or was skipped while the local runtime's
 *  capabilities were unknown, kept that host's agents off the chat route for the whole session. */
export async function relearnHostStructuredAgents(
  executionHostId: string,
  hostCapabilities: readonly string[] | null | undefined,
  statuses: HostStructuredAgentsStatuses
): Promise<void> {
  const runtimeId = currentRuntimeId(executionHostId, statuses)
  if (runtimeId === undefined || isCurrentList(executionHostId, runtimeId)) {
    return
  }
  const capabilities =
    runtimeId === null && !hostCapabilities
      ? await ensureLocalRuntimeCapabilities()
      : hostCapabilities
  await loadHostStructuredAgents(executionHostId, capabilities, runtimeId)
}

/** Drops hosts no longer paired; a stale runtime is already ignored by the reader. */
export function retainHostStructuredAgents(executionHostIds: ReadonlySet<string>): void {
  let removed = false
  for (const id of entries.keys()) {
    if (!executionHostIds.has(id)) {
      entries.delete(id)
      forgetHostPluginAgents(id)
      removed = true
    }
  }
  for (const [key, read] of failed) {
    if (!executionHostIds.has(key.split('\u0000')[0])) {
      clearTimeout(read.retry)
      failed.delete(key)
    }
  }
  if (removed) {
    publish()
  }
}

export function subscribeHostStructuredAgents(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function hostRuntimeKey(executionHostId: string, runtimeId: string | null): string {
  return `${executionHostId}\u0000${runtimeId ?? ''}`
}

export function resetHostStructuredAgentsForTests(): void {
  entries.clear()
  inflight.clear()
  failed.forEach(({ retry }) => clearTimeout(retry))
  failed.clear()
  rosterRevisions.clear()
  missedAnnouncements.clear()
  resetPluginAgentDirectoryForTests()
  publish()
}
