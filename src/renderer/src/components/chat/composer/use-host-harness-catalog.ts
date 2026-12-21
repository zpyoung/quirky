import { useCallback, useMemo, useRef, useState } from 'react'
import type {
  AgentSessionModelCatalogResult,
  AgentSessionModelOption
} from '../../../../../shared/agent-session-wire'
import { getExecutionHostLabel } from '../../../../../shared/execution-host'
import { isPluginAgentId } from '../../../../../shared/plugins/plugin-agent-id'
import { getHostDisplayLabelOverrides } from '../../../../../shared/host-setting-overrides'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  readHostModelCatalogSnapshot,
  recordHostModelCatalogSnapshot
} from '@/runtime/host-model-catalog-snapshots'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import {
  useSwitchableHarnesses,
  type SwitchableHarness,
  type SwitchableHarnessReason
} from '@/runtime/use-switchable-harnesses'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { ComposerPluginAgent } from './composer-types'

const CATALOG_READ = { newLaunch: false, seedsModel: false } as const

/** The host's listed models for `agent`, its default first; null while nothing is listed. */
export function listedModels(
  target: RuntimeClientTarget,
  agent: string
): readonly AgentSessionModelOption[] | null {
  const catalog = readHostModelCatalogSnapshot(target, agent, CATALOG_READ)
  if (!catalog || catalog.origin === 'unknown' || catalog.models.length === 0) {
    return null
  }
  return [...catalog.models].sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
}

/**
 * Reads the host's account-level catalog for `agent` into the snapshot store, and when the host
 * reports its first listing still running, holds a second read until that listing lands. A failed
 * read records nothing: it is not evidence the host has no list. Answers whether the host said
 * there is nothing to pick for want of a sign-in.
 */
async function loadHostCatalog(target: RuntimeClientTarget, agent: string): Promise<boolean> {
  const read = (params: { agent: string; waitForListing?: true }) =>
    callStructuredAgentSession<AgentSessionModelCatalogResult>(
      target,
      'agentSession.modelCatalog',
      params
    )
  try {
    let catalog = await read({ agent })
    recordHostModelCatalogSnapshot(target, agent, null, catalog)
    if (catalog.listingInProgress === true) {
      catalog = await read({ agent, waitForListing: true })
      recordHostModelCatalogSnapshot(target, agent, null, catalog)
    }
    return (
      catalog.unavailable?.reason === 'notSignedIn' ||
      (catalog.origin !== 'unknown' && catalog.models.length === 0)
    )
  } catch {
    // the picker settles on the default model
    return false
  }
}

/** Asks the host to look for agent programs again, which also refreshes its health snapshot. */
function refreshHostAgents(target: RuntimeClientTarget): void {
  const state = useAppStore.getState()
  void (
    target.kind === 'environment'
      ? state.refreshRuntimeDetectedAgents(target.environmentId)
      : state.refreshDetectedAgents()
  ).catch(() => undefined)
}

function openPluginSettings(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({ pane: 'plugins', repoId: null })
  openSettingsPage()
}

/** Why a harness can't run on `host`, worded for a picker row. */
export function harnessUnavailableWords(
  reason: SwitchableHarnessReason | null,
  host: string
): string {
  switch (reason) {
    case 'signed-out':
      return translate(
        'components.chat.composer.harnessSignedOut',
        'signed out, sign in in Accounts'
      )
    case 'not-on-host':
      return translate('components.chat.composer.harnessNotOnHost', 'not available on {{host}}', {
        host
      })
    case 'host-update':
      return translate(
        'components.chat.composer.harnessHostUpdate',
        'update Quirky on {{host}} to use this engine',
        { host }
      )
    case 'check-failed':
      return translate(
        'components.chat.composer.harnessCheckFailed',
        "couldn't check on {{host}}",
        { host }
      )
    case 'not-installed':
    case null:
      return translate(
        'components.chat.composer.harnessNotInstalled',
        'not installed on {{host}}',
        { host }
      )
  }
}

export type HostHarnessCatalog = {
  /** Every harness the host reports. */
  roster: readonly SwitchableHarness[]
  /** The roster less the harnesses switched off in Settings > Chat engines. */
  harnesses: readonly SwitchableHarness[]
  /** Whether Settings > Chat engines switched `agent` off. */
  switchedOff: (agent: string) => boolean
  hostLabel: string
  /** The models listed for `agent`, or null while unread or unlisted. */
  modelsOf: (agent: string) => readonly AgentSessionModelOption[] | null
  /** Whether a catalog read for `agent` has settled, listed or not. */
  catalogSettled: (agent: string) => boolean
  /** Starts reading `agent`'s catalog once; a no-op when it is listed or being read. */
  prepare: (agent: string) => void
}

export type HostPluginAgentFacts = {
  /** What a picker shows for a plugin's agent; undefined for a built-in. */
  pluginAgent: (agent: string) => ComposerPluginAgent | undefined
}

/**
 * The harnesses a host can run and the models each lists, with no chat attached: what a harness
 * and model picker reads, whether it switches a chat or names a peer. `hold` keeps the host's
 * harness roster subscribed.
 */
export function useHostHarnessCatalog(
  target: RuntimeClientTarget,
  options: { hold: boolean }
): HostHarnessCatalog & HostPluginAgentFacts {
  const roster = useSwitchableHarnesses(target, { hold: options.hold })
  const settings = useAppStore((state) => state.settings)
  const hostId = executionHostIdForStructuredTarget(target)
  const hostLabel =
    getHostDisplayLabelOverrides(settings).get(hostId) ?? getExecutionHostLabel(hostId)
  const providers: Partial<Record<string, boolean>> | undefined = settings?.nativeChatProviders
  const switchedOff = useCallback((agent: string) => providers?.[agent] === false, [providers])

  const [readCatalogs, setReadCatalogs] = useState<
    ReadonlyMap<string, readonly AgentSessionModelOption[] | null>
  >(() => new Map())
  const catalogRequests = useRef(new Set<string>())
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set())
  const [signedOut, setSignedOut] = useState<ReadonlySet<string>>(() => new Set())
  const readCatalog = useCallback(
    (agent: string) => {
      catalogRequests.current.add(agent)
      setAsked((current) => new Set(current).add(agent))
      void loadHostCatalog(target, agent).then((noSignIn) => {
        setSignedOut((current) => {
          const next = new Set(current)
          if (noSignIn) {
            next.add(agent)
          } else {
            next.delete(agent)
          }
          return next
        })
        setReadCatalogs((current) => new Map(current).set(agent, listedModels(target, agent)))
      })
    },
    [target]
  )
  const prepare = useCallback(
    (agent: string) => {
      if (!listedModels(target, agent) && !catalogRequests.current.has(agent)) {
        readCatalog(agent)
      }
    },
    [readCatalog, target]
  )
  const modelsOf = useCallback(
    (agent: string) => readCatalogs.get(agent) ?? listedModels(target, agent),
    [readCatalogs, target]
  )
  const catalogSettled = useCallback(
    (agent: string) => readCatalogs.has(agent) || listedModels(target, agent) !== null,
    [readCatalogs, target]
  )
  const harnesses = useMemo(
    () => roster.filter((entry) => !switchedOff(entry.agent)),
    [roster, switchedOff]
  )
  const remote = target.kind !== 'local'
  const pluginAgent = useCallback(
    (agent: string): ComposerPluginAgent | undefined => {
      if (!isPluginAgentId(agent)) {
        return undefined
      }
      return {
        status: roster.find((entry) => entry.agent === agent)?.pluginStatus ?? null,
        models: modelsOf(agent)
          ? 'listed'
          : signedOut.has(agent)
            ? 'signed-out'
            : catalogSettled(agent)
              ? 'listed'
              : asked.has(agent)
                ? 'loading'
                : 'unasked',
        hostLabel,
        remote,
        checkAgain: () => {
          refreshHostAgents(target)
          setReadCatalogs((current) => {
            const next = new Map(current)
            next.delete(agent)
            return next
          })
          readCatalog(agent)
        },
        openPlugins: openPluginSettings
      }
    },
    [asked, catalogSettled, hostLabel, modelsOf, readCatalog, remote, roster, signedOut, target]
  )
  return {
    roster,
    harnesses,
    switchedOff,
    hostLabel,
    modelsOf,
    catalogSettled,
    prepare,
    pluginAgent
  }
}
