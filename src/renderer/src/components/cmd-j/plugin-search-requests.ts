import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/runtime-client-target'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host'
import { PLUGIN_RUNTIME_PANELS_CAPABILITY } from '../../../../shared/host-runtime-capabilities'
import {
  PLUGIN_SEARCH_PAGE_MAX,
  PLUGIN_SEARCH_PROJECTS_MAX,
  pluginSearchReplySchema,
  readPluginSearchSources,
  type PluginSearchItem,
  type PluginSearchSource
} from '../../../../shared/plugins/plugin-search'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import type { Repo } from '../../../../shared/repo-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { SidebarHostOption } from '../sidebar/sidebar-host-options'
import type { PaletteSearchRequest } from '../use-palette-search-requests'
import type { PaletteFilterState } from './palette-filter'

const HOST_TIMEOUT_MS = 10_000

export type PluginSearchGroup = {
  source: PluginSearchSource
  hostId: ExecutionHostId
  hostLabel: string
  items: PluginSearchItem[]
  total: number
}
export type HostPluginSearch = { groups: PluginSearchGroup[]; failures: string[] }

/** What each paired host offered when it last answered, kept while this palette stays open. */
export type PluginSearchCatalogs = Map<
  ExecutionHostId,
  { session: object; sources: PluginSearchSource[] }
>

/** The hosts to search with their projects. No `projectKeys` means everything the plugin may read. */
export function pluginSearchHosts(
  hosts: readonly Pick<SidebarHostOption, 'id' | 'kind' | 'label'>[],
  filter: PaletteFilterState,
  repos: readonly Repo[]
): { id: ExecutionHostId; label: string; projectKeys?: string[] }[] {
  return hosts.flatMap(({ id, kind, label }) => {
    // Plugins run on this Mac and on paired hosts, never on a plain SSH host.
    if (kind === 'ssh' || (filter.hostIds.length > 0 && !filter.hostIds.includes(id))) {
      return []
    }
    if (filter.repoIds.length === 0) {
      return [{ id, label }]
    }
    const projectKeys = new Set(
      repos
        .filter((repo) => filter.repoIds.includes(repo.id) && getRepoExecutionHostId(repo) === id)
        .map((repo) => `project:${getProjectIdentityKey(repo)}`)
    )
    return projectKeys.size > 0
      ? [{ id, label, projectKeys: [...projectKeys].slice(0, PLUGIN_SEARCH_PROJECTS_MAX) }]
      : []
  })
}

async function pairedHostSources(
  hostId: ExecutionHostId,
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  session: object,
  catalogs: PluginSearchCatalogs,
  signal: AbortSignal
): Promise<PluginSearchSource[]> {
  const cached = catalogs.get(hostId)
  if (cached?.session === session) {
    return cached.sources
  }
  const supported = await runtimeEnvironmentSupportsCapability(
    target.environmentId,
    PLUGIN_RUNTIME_PANELS_CAPABILITY,
    HOST_TIMEOUT_MS
  )
  const plugins = supported
    ? await callRuntimeRpc<unknown>(target, 'plugins.list', undefined, {
        signal,
        timeoutMs: HOST_TIMEOUT_MS
      })
    : []
  const sources = readPluginSearchSources(Array.isArray(plugins) ? plugins : [])
  catalogs.set(hostId, { session, sources })
  return sources
}

export function createPluginSearchRequests({
  query,
  hosts,
  localSources,
  catalogs,
  session,
  signal
}: {
  query: string
  hosts: ReturnType<typeof pluginSearchHosts>
  localSources: PluginSearchSource[]
  catalogs: PluginSearchCatalogs
  session: object
  signal: AbortSignal
}): PaletteSearchRequest<HostPluginSearch>[] {
  return hosts.flatMap(({ id, label, projectKeys }) => {
    const target = ipcOrRuntimeTargetForHostId(id)
    if (!target || (id === LOCAL_EXECUTION_HOST_ID && localSources.length === 0)) {
      return []
    }
    const run = async (): Promise<HostPluginSearch> => {
      const sources =
        target.kind === 'local'
          ? localSources
          : await pairedHostSources(id, target, session, catalogs, signal)
      const answers = await Promise.allSettled(
        sources.map(async (source): Promise<PluginSearchGroup> => {
          const call = {
            pluginKey: source.pluginKey,
            commandId: source.command,
            args: { query, limit: PLUGIN_SEARCH_PAGE_MAX, ...(projectKeys ? { projectKeys } : {}) }
          }
          const reply = pluginSearchReplySchema.parse(
            target.kind === 'local'
              ? await window.api.plugins.invokeCommand(call)
              : await callRuntimeRpc<unknown>(target, 'plugins.invokeCommand', call, {
                  signal,
                  timeoutMs: HOST_TIMEOUT_MS
                })
          )
          if (!reply.ok) {
            throw new Error(reply.code)
          }
          const { items, total } = reply.value
          return { source, hostId: id, hostLabel: label, items, total }
        })
      )
      const groups = answers.flatMap((answer) =>
        answer.status === 'fulfilled' ? [answer.value] : []
      )
      if (groups.length < sources.length) {
        // The plugin may have reloaded or been turned off, so ask what the host offers next time.
        catalogs.set(id, { session: {}, sources })
      }
      return {
        groups,
        failures: sources
          .filter((_, index) => answers[index].status === 'rejected')
          .map(({ pluginName }) => `${pluginName} · ${label}`)
      }
    }
    return [{ id, label, run }]
  })
}
