import { useSyncExternalStore } from 'react'
import {
  AGENT_CLI_UPDATE_MAX_MS,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateRunResult
} from '../../../shared/agent-cli-update'
import {
  AgentCliUpdateCheckResultSchema,
  AgentCliUpdateRunResultSchema
} from '../../../shared/rpc-contract/agent-cli-update-results'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../shared/runtime-host-status'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { callHostRoute } from './host-route-call'
import type { HostRoute } from './runtime-client-target'

const OPEN_REFRESH_MS = 10_000
const LOCAL_KEY = 'local'

type Host = {
  key: string
  name: string | null
  route: HostRoute
  online: boolean
  runtimeId?: string
}

type RunFailure = Extract<AgentCliUpdateRunResult, { ok: false }>
export type AgentCliUpdateGroup = {
  key: string
  name: string | null
  online: boolean
  updates: readonly AgentCliUpdate[]
  updating: AgentCliUpdateAgent | null
  failures: Partial<Record<AgentCliUpdateAgent, RunFailure>>
}

type HostState = {
  host: Host
  updates: AgentCliUpdate[]
  hostUpdating: AgentCliUpdateAgent | null
  running: AgentCliUpdateAgent | null
  failures: Partial<Record<AgentCliUpdateAgent, RunFailure>>
  check?: Promise<void>
  checkedAt: number
  revision: number
}

const hosts = new Map<string, HostState>()
const listeners = new Set<() => void>()
const EMPTY: readonly AgentCliUpdateGroup[] = []
let groups = EMPTY

function publish(): void {
  const next: AgentCliUpdateGroup[] = []
  for (const { host, updates, hostUpdating, running, failures } of hosts.values()) {
    const updating = running ?? hostUpdating
    if (updates.length > 0 || updating) {
      next.push({
        key: host.key,
        name: host.name,
        online: host.online,
        updates,
        updating,
        failures
      })
    }
  }
  if (next.length || groups.length) {
    groups = next.length ? next : EMPTY
    listeners.forEach((listen) => listen())
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function watchAgentCliUpdateFailure(
  key: string,
  agent: AgentCliUpdateAgent,
  failure: RunFailure,
  onRetired: () => void
): () => void {
  const checkFailure = () => {
    if (hosts.get(key)?.failures[agent] !== failure) {
      stop()
      onRetired()
    }
  }
  const stop = subscribe(checkFailure)
  checkFailure()
  return stop
}

export function useAgentCliUpdateGroups(): readonly AgentCliUpdateGroup[] {
  return useSyncExternalStore(subscribe, () => groups)
}

export function useAgentCliUpdateGroup(
  environmentId: string | null
): AgentCliUpdateGroup | undefined {
  return useAgentCliUpdateGroups().find((group) => {
    const target = hosts.get(group.key)?.host.route.target
    return environmentId === null
      ? target?.kind === 'local'
      : target?.kind === 'environment' && target.environmentId === environmentId
  })
}

type HostCatalog = Pick<
  AppState,
  'runtimeEnvironments' | 'runtimeStatusByEnvironmentId' | 'removedRuntimeEnvironmentIds'
>

function currentHosts(state: HostCatalog): Host[] {
  const result: Host[] = isPairedWebClientWindow()
    ? []
    : [
        {
          key: LOCAL_KEY,
          name: null,
          route: { target: { kind: 'local' }, at: 'local' },
          online: true
        }
      ]
  for (const env of state.runtimeEnvironments) {
    const entry = state.runtimeStatusByEnvironmentId.get(env.id)
    const status = lastVerifiedRuntimeStatus(entry)
    if (
      !status?.capabilities?.includes(AGENT_CLI_UPDATE_RUNTIME_CAPABILITY) ||
      state.removedRuntimeEnvironmentIds.has(env.id) ||
      isRuntimeHostContactRevoked(entry) ||
      (entry?.snapshot && entry.snapshot.pairingRevision !== (env.pairingRevision ?? env.createdAt))
    ) {
      continue
    }
    result.push({
      key: JSON.stringify([env.id, env.pairingRevision ?? env.createdAt, status.runtimeId]),
      name: env.name,
      route: { target: { kind: 'environment', environmentId: env.id }, at: 'local' },
      runtimeId: status.runtimeId,
      online: Boolean(entry?.status)
    })
  }
  return result
}

function readHost(entry: HostState, force = false): Promise<void> | undefined {
  const { host, revision } = entry
  if (!host.online || (!force && Date.now() - entry.checkedAt < OPEN_REFRESH_MS)) {
    return entry.check
  }
  entry.check ??= callHostRoute<unknown>(host.route, 'agentCliUpdate.check', undefined, {
    timeoutMs: 35_000,
    expectedEnvironmentRuntimeId: host.runtimeId
  })
    .then((response) => {
      if (hosts.get(host.key) !== entry || entry.revision !== revision) {
        return
      }
      const { updates, updating } = AgentCliUpdateCheckResultSchema.parse(response)
      // The check doesn't probe a CLI while its updater is replacing it.
      const pending = updating && entry.updates.find(({ agent }) => agent === updating)
      entry.updates = pending ? [...updates, pending] : updates
      entry.hostUpdating = updating
      entry.failures = Object.fromEntries(
        Object.entries(entry.failures).filter(([agent]) =>
          entry.updates.some((row) => row.agent === agent && row.action.kind === 'update')
        )
      )
      entry.checkedAt = Date.now()
      publish()
    })
    // Old hosts (including a desktop talking to an older local runtime) have no data to show.
    .catch(() => {})
    .finally(() => {
      delete entry.check
    })
  return entry.check
}

export function followAgentCliUpdateHosts(): () => void {
  const sync = (state: HostCatalog): void => {
    const wanted = new Set<string>()
    let changed = false
    for (const host of currentHosts(state)) {
      wanted.add(host.key)
      const entry = hosts.get(host.key)
      if (!entry) {
        const next: HostState = {
          host,
          updates: [],
          failures: {},
          running: null,
          hostUpdating: null,
          checkedAt: 0,
          revision: 0
        }
        hosts.set(host.key, next)
        void readHost(next)
      } else if (host.online !== entry.host.online || host.name !== entry.host.name) {
        const reconnected = host.online && !entry.host.online
        entry.host = host
        changed = true
        if (reconnected) {
          void readHost(entry, true)
        }
      }
    }
    for (const key of hosts.keys()) {
      if (!wanted.has(key)) {
        hosts.delete(key)
        changed = true
      }
    }
    if (changed) {
      publish()
    }
  }
  sync(useAppStore.getState())
  return useAppStore.subscribe((state, previous) => {
    if (
      state.runtimeEnvironments !== previous.runtimeEnvironments ||
      state.runtimeStatusByEnvironmentId !== previous.runtimeStatusByEnvironmentId ||
      state.removedRuntimeEnvironmentIds !== previous.removedRuntimeEnvironmentIds
    ) {
      sync(state)
    }
  })
}

export function refreshAgentCliUpdateGroups(force = false): void {
  for (const entry of hosts.values()) {
    void readHost(entry, force)
  }
}

export async function updateAgentCliOnHost(
  key: string,
  agent: AgentCliUpdateAgent,
  expectedFailure: RunFailure | undefined
): Promise<AgentCliUpdateRunResult | null> {
  const entry = hosts.get(key)
  if (
    !entry?.host.online ||
    entry.running ||
    entry.hostUpdating ||
    entry.failures[agent] !== expectedFailure ||
    !entry.updates.some((row) => row.agent === agent && row.action.kind === 'update')
  ) {
    return null
  }
  const { route, runtimeId } = entry.host
  entry.running = agent
  entry.failures = { ...entry.failures }
  delete entry.failures[agent]
  entry.revision++
  publish()
  let result: AgentCliUpdateRunResult
  try {
    const response = await callHostRoute<unknown>(
      route,
      'agentCliUpdate.run',
      { agent },
      {
        timeoutMs: AGENT_CLI_UPDATE_MAX_MS + 75_000,
        expectedEnvironmentRuntimeId: runtimeId
      }
    )
    const parsed = AgentCliUpdateRunResultSchema.safeParse(response)
    if (!parsed.success) {
      throw new Error('Host returned an invalid agent CLI update result.')
    }
    result = parsed.data
  } catch (error) {
    result = {
      ok: false,
      reason: 'failed',
      output: error instanceof Error ? error.message : undefined
    }
  }
  if (hosts.get(key) !== entry) {
    return null
  }
  entry.running = null
  entry.hostUpdating = null
  entry.revision++
  if (result.ok) {
    entry.updates = entry.updates.filter((update) => update.agent !== agent)
  } else {
    entry.failures = { ...entry.failures, [agent]: result }
  }
  publish()
  void Promise.resolve(entry.check).then(() => {
    if (hosts.get(key) === entry && !entry.running) {
      void readHost(entry, true)
    }
  })
  return result
}
