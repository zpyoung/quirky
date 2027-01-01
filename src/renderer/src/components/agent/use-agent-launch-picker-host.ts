import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import {
  readHostModelCatalogSnapshot,
  recordHostModelCatalogSnapshot
} from '@/runtime/host-model-catalog-snapshots'
import { getHostDisplayLabelOverrides } from '../../../../shared/host-setting-overrides'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session-wire'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation
} from '../../../../shared/agent-launch-settings'
import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../../../shared/agent-launch-picker-defaults'
import { agentLaunchSettingsMutationUpdates } from '../../../../shared/agent-launch-settings'
import {
  readHostAgentLaunchSettings,
  mutateHostAgentLaunchSettings
} from '@/components/settings/agent-launch-settings-transport'
import { useSwitchableHarnesses } from '@/runtime/use-switchable-harnesses'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import {
  PI_BOLT_AGENT_ID,
  piBoltDefaultSettings,
  piBoltIsDefault,
  piBoltSwitchedOff
} from '../../../../shared/plugins/pi-bolt-agent-id'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { AgentCatalogEntry } from '@/lib/agent-catalog'

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const NO_MODELS: ReadonlyMap<StructuredAgentId, AgentSessionModelCatalogResult> = new Map()

type SearchListings = {
  asked: Set<StructuredAgentId>
  waiting: StructuredAgentId[]
  running: number
}

const newSearchListings = (): SearchListings => ({ asked: new Set(), waiting: [], running: 0 })

export function useAgentLaunchPickerHost(
  target: AgentDetectionTarget | null | undefined,
  open: boolean,
  allowChat: boolean,
  agents: readonly AgentCatalogEntry[] | undefined,
  detectedAgents?: readonly TuiAgent[],
  builtInEnginesOnly = false,
  allowPiBolt = false
) {
  const environmentId = target?.kind === 'runtime' ? target.environmentId : null
  const connectionId = target?.kind === 'ssh' ? target.connectionId : null
  const worktree =
    target?.kind === 'local' || target?.kind === 'runtime'
      ? (target.worktreeId ?? undefined)
      : undefined
  const environment = useAppStore((s) =>
    environmentId === null ? undefined : s.runtimeEnvironments.find((e) => e.id === environmentId)
  )
  const revision = environment?.pairingRevision ?? environment?.createdAt
  const runtimeTarget = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : LOCAL),
    [environmentId]
  )
  const owner = useMemo(
    () =>
      environmentId === null
        ? null
        : {
            environmentId,
            pairingRevision: revision
          },
    [environmentId, revision]
  )
  const scope = JSON.stringify([target?.kind, environmentId, revision, connectionId, worktree])
  const capability = useStructuredAgentSessionHostCapabilityState(
    environmentId !== null ? runtimeTarget : null,
    AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY
  )
  const detection = useDetectedAgents(detectedAgents ? undefined : target)
  const detectedIds = detectedAgents ?? detection.detectedIds
  const { needsServerUpdate, refresh: refreshDetection } = detection
  const localSettings = useAppStore((s) => s.settings)
  const [paired, setPaired] = useState<{
    owner: NonNullable<typeof owner>
    settings: AgentLaunchSettings
  }>()
  const pairedSettings = owner && paired?.owner === owner ? paired.settings : undefined
  const settings =
    environmentId !== null ? pairedSettings : connectionId === null ? localSettings : undefined
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const hostId =
    environmentId !== null
      ? toRuntimeExecutionHostId(environmentId)
      : connectionId !== null
        ? toSshExecutionHostId(connectionId)
        : LOCAL_EXECUTION_HOST_ID
  const hostLabel =
    getHostDisplayLabelOverrides(localSettings).get(hostId) ??
    environment?.name ??
    (environmentId !== null ? 'this host' : connectionId !== null ? 'this SSH host' : 'this Mac')
  const optionsDisabled =
    connectionId !== null || (environmentId !== null && capability !== 'supported')
  const disabledReason =
    connectionId !== null
      ? 'Model and effort are not available on SSH hosts. The agent’s own defaults apply.'
      : environmentId !== null && capability !== 'supported'
        ? capability === 'unknown'
          ? `Checking launch options on ${hostLabel}…`
          : `Update Quirky on ${hostLabel} to pick models here. The agent’s own defaults apply.`
        : undefined

  useEffect(() => {
    if (!owner || !open) {
      return
    }
    const controller = new AbortController()
    void readHostAgentLaunchSettings(owner, controller.signal)
      .then((next) => {
        if (next && !controller.signal.aborted) {
          setPaired({ owner, settings: next })
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [owner, open])

  const mutate = async (mutation: AgentLaunchSettingsMutation): Promise<void> => {
    if (owner) {
      setPaired({ owner, settings: await mutateHostAgentLaunchSettings(owner, mutation) })
    } else if (connectionId === null) {
      const state = useAppStore.getState()
      await state.updateSettings({
        ...agentLaunchSettingsMutationUpdates(state.settings ?? {}, mutation),
        ...(mutation.type === 'default' && piBoltIsDefault(state.settings)
          ? { defaultAgentOpensChat: false }
          : {})
      })
    }
  }

  const chatAllowed = (allowChat || allowPiBolt) && connectionId === null && !needsServerUpdate
  const roster = useSwitchableHarnesses(runtimeTarget, { hold: open && chatAllowed })
  const switchedOff: Partial<Record<string, boolean>> = localSettings?.nativeChatProviders ?? {}
  const runnable = chatAllowed
    ? roster.flatMap(({ agent, state }) =>
        state === 'available' &&
        switchedOff[agent] !== false &&
        (allowChat || agent === PI_BOLT_AGENT_ID)
          ? [agent]
          : []
      )
    : []
  // A plugin's agent is not a detected CLI, so detection and the Agents settings don't apply to it.
  const engines: StructuredAgentId[] = [
    ...runnable
      .filter(isTuiAgent)
      .filter(
        (agent) =>
          isTuiAgentEnabled(agent, settings?.disabledTuiAgents) && detectedIds?.includes(agent)
      ),
    ...runnable.filter(
      (agent) =>
        isPluginAgentId(agent) &&
        (agent === PI_BOLT_AGENT_ID
          ? (allowPiBolt || !builtInEnginesOnly) &&
            target !== undefined &&
            !piBoltSwitchedOff(localSettings) &&
            pairedSettings?.piBoltEnabled !== false
          : !builtInEnginesOnly)
    )
  ]
  const enginePreference = localSettings?.newChatEngine?.agent
  const preferredEngine =
    engines.find((agent) => agent === enginePreference && agent !== PI_BOLT_AGENT_ID) ??
    engines.find((agent) => agent !== PI_BOLT_AGENT_ID)
  const setPiBoltDefault = () => {
    const state = useAppStore.getState()
    void state.updateSettings(piBoltDefaultSettings(state.settings))
  }
  const detected = useMemo(
    () => (detectedIds === null ? null : new Set(detectedIds)),
    [detectedIds]
  )
  const catalog = agents ?? getAgentCatalog()
  const entries = catalog.filter((agent) =>
    isTuiAgentEnabled(agent.id, settings?.disabledTuiAgents)
  )
  const hasReady = entries.some(({ id }) => detected?.has(id))
  const visibleAgents = hasReady || detected === null ? entries : catalog
  const managedAgentSettings = () => {
    openSettingsTarget({ pane: 'agents', repoId: null })
    openSettingsPage()
  }
  return {
    scope,
    runtimeTarget,
    worktree,
    disabledReason,
    optionsDisabled,
    needsServerUpdate,
    detected,
    visibleAgents,
    engines,
    preferredEngine,
    hostLabel,
    settings,
    localSettings,
    mutate,
    managedAgentSettings,
    setPiBoltDefault,
    refreshDetection
  }
}

export function useLaunchPickerCatalog(
  target: RuntimeClientTarget,
  scope: string,
  worktree: string | undefined,
  selected: StructuredAgentId | null,
  enabled: boolean
) {
  const [state, setState] = useState<{
    scope: string
    catalogs: ReadonlyMap<StructuredAgentId, AgentSessionModelCatalogResult>
  }>()
  const [busy, setBusy] = useState<{ scope: string; agents: ReadonlySet<StructuredAgentId> }>()
  const requests = useRef(new Map<string, Promise<void>>())
  const activeScope = useRef<string | null>(scope)
  const search = useRef(newSearchListings())
  useEffect(() => {
    activeScope.current = scope
    search.current = newSearchListings()
    return () => {
      activeScope.current = null
    }
  }, [scope])
  const load = useCallback(
    (agent: StructuredAgentId, refresh = false): Promise<void> => {
      if (activeScope.current !== scope) {
        return Promise.resolve()
      }
      const key = `${scope}:${agent}`
      const inFlight = requests.current.get(key)
      if (inFlight) {
        return inFlight
      }
      setBusy((current) => ({
        scope,
        agents: new Set([...(current?.scope === scope ? current.agents : []), agent])
      }))
      const params = { agent, launchPicker: true, ...(worktree ? { worktree } : {}) }
      const receive = (catalog: AgentSessionModelCatalogResult): void => {
        if (activeScope.current !== scope) {
          return
        }
        if (catalog.origin !== 'unknown') {
          recordHostModelCatalogSnapshot(target, agent, worktree ?? null, catalog)
        }
        setState((current) => ({
          scope,
          catalogs: new Map(current?.scope === scope ? current.catalogs : NO_MODELS).set(
            agent,
            catalog
          )
        }))
      }
      const read = callStructuredAgentSession<AgentSessionModelCatalogResult>(
        target,
        'agentSession.modelCatalog',
        refresh ? { ...params, refresh: true, waitForListing: true } : params
      )
        .then(async (catalog) => {
          receive(catalog)
          if (catalog.listingInProgress) {
            receive(
              await callStructuredAgentSession<AgentSessionModelCatalogResult>(
                target,
                'agentSession.modelCatalog',
                { ...params, waitForListing: true }
              )
            )
          }
        })
        .catch(() => {})
        .finally(() => {
          requests.current.delete(key)
          setBusy((current) => {
            if (current?.scope !== scope) {
              return current
            }
            const remaining = new Set(current.agents)
            remaining.delete(agent)
            return { scope, agents: remaining }
          })
        })
      requests.current.set(key, read)
      return read
    },
    [scope, target, worktree]
  )
  useEffect(() => {
    if (enabled && selected) {
      void load(selected)
    }
  }, [enabled, load, selected])
  const catalogOf = (agent: StructuredAgentId): AgentSessionModelCatalogResult | undefined =>
    (state?.scope === scope ? state.catalogs.get(agent) : undefined) ??
    readHostModelCatalogSnapshot(target, agent, { newLaunch: false, worktree, seedsModel: false })
  const loadSearch = (agents: readonly StructuredAgentId[]): void => {
    const listings = search.current
    for (const agent of agents) {
      if (!listings.asked.has(agent) && !catalogOf(agent)) {
        listings.asked.add(agent)
        listings.waiting.push(agent)
      }
    }
    const list = async (): Promise<void> => {
      listings.running += 1
      let agent = listings.waiting.shift()
      // a new host scope replaces the listings, which ends the old scope's queue
      while (agent && search.current === listings) {
        await load(agent)
        agent = listings.waiting.shift()
      }
      listings.running -= 1
    }
    while (listings.running < 2 && listings.waiting.length > 0) {
      void list()
    }
  }
  return {
    catalogOf,
    load,
    loadSearch,
    refreshing: busy?.scope === scope && selected !== null && busy.agents.has(selected)
  }
}
