import { useMemo, useState } from 'react'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import {
  PLUGIN_SEARCH_QUERY_MAX,
  readPluginSearchSources
} from '../../../shared/plugins/plugin-search'
import {
  createPluginSearchRequests,
  pluginSearchHosts,
  type HostPluginSearch,
  type PluginSearchCatalogs,
  type PluginSearchGroup
} from './cmd-j/plugin-search-requests'
import { usePaletteSearchRequests } from './use-palette-search-requests'
import type { PluginSearchPaletteItem } from './worktree-jump-palette-model'
import type { WorktreeJumpPaletteFilter } from './use-worktree-jump-palette-filter'
import type { WorktreeJumpPaletteLocalState } from './use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteStoreState } from './use-worktree-jump-palette-store-state'

const PREVIEW_ROWS = 8

type Input = Pick<WorktreeJumpPaletteStoreState, 'visible' | 'repos'> &
  Pick<WorktreeJumpPaletteLocalState, 'query' | 'filter'> &
  Pick<WorktreeJumpPaletteFilter, 'hostOptions' | 'filterModel'>

export type PluginSearchSection = {
  pluginKey: string
  label: string
  items: PluginSearchPaletteItem[]
  /** Matches that aren't shown yet. */
  more: number
  onSeeMore?: () => void
}

/** Each host's best match comes first, so one host can't push another off the list. */
function rankAcrossHosts(groups: readonly PluginSearchGroup[]): PluginSearchPaletteItem[] {
  return groups
    .flatMap(({ items, source, hostId, hostLabel }) =>
      items.map((item, rank) => ({
        rank,
        entry: {
          id: `plugin-search:${hostId}:${source.pluginKey}:${item.route}`,
          type: 'plugin-search' as const,
          result: { source, hostId, hostLabel, item }
        }
      }))
    )
    .sort((a, b) => a.rank - b.rank)
    .map(({ entry }) => entry)
}

export function useWorktreeJumpPalettePluginSearch({
  visible,
  query,
  repos,
  filter,
  hostOptions,
  filterModel
}: Input) {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const localSources = useMemo(() => readPluginSearchSources(plugins), [plugins])
  const [catalogs] = useState<PluginSearchCatalogs>(() => new Map())
  const [expanded, setExpanded] = useState<string | null>(null)
  const session = useMemo(() => ({ visible }), [visible])
  const text = query.trim()
  const hosts = pluginSearchHosts(
    hostOptions,
    {
      ...filter,
      hostIds: filter.hostIds.flatMap((id) => [
        id,
        ...(filterModel.equivalentHostIdsById?.get(id) ?? [])
      ])
    },
    repos
  )
  // Grants are part of the key, so taking a project away drops results that came from it.
  const requestKey = JSON.stringify([
    text,
    hosts,
    localSources,
    plugins.filter(({ slots }) => slots?.some(({ search }) => search)).map((p) => p.projectScopes)
  ])
  const { results, loading, failures, retry } = usePaletteSearchRequests<HostPluginSearch>({
    visible,
    enabled: visible && text.length >= 2 && text.length <= PLUGIN_SEARCH_QUERY_MAX,
    requestKey,
    buildRequests: (signal) =>
      createPluginSearchRequests({ query: text, hosts, localSources, catalogs, session, signal })
  })
  const pluginSearchSections = useMemo(() => {
    const byPlugin = new Map<string, PluginSearchGroup[]>()
    for (const group of (results ?? []).flatMap(({ groups }) => groups)) {
      const { pluginKey } = group.source
      byPlugin.set(pluginKey, [...(byPlugin.get(pluginKey) ?? []), group])
    }
    return [...byPlugin].flatMap(([pluginKey, groups]): PluginSearchSection[] => {
      const found = rankAcrossHosts(groups)
      if (found.length === 0) {
        return []
      }
      const sectionKey = `${pluginKey}:${requestKey}`
      const items = expanded === sectionKey ? found : found.slice(0, PREVIEW_ROWS)
      return [
        {
          pluginKey,
          label: groups[0].source.pluginName,
          items,
          more: groups.reduce((sum, { total }) => sum + total, 0) - items.length,
          ...(items.length < found.length ? { onSeeMore: () => setExpanded(sectionKey) } : {})
        }
      ]
    })
  }, [results, expanded, requestKey])
  const pluginSearchItems = useMemo(
    () => pluginSearchSections.flatMap(({ items }) => items),
    [pluginSearchSections]
  )
  // An offline host is only worth a warning when something is known to answer searches.
  const used =
    localSources.length > 0 || [...catalogs.values()].some(({ sources }) => sources.length > 0)
  return {
    pluginSearchItems,
    pluginSearchSections,
    pluginSearchLoading: loading && used,
    pluginSearchFailures: used
      ? [...failures, ...(results ?? []).flatMap((result) => result.failures)]
      : [],
    retryPluginSearch: retry
  }
}
export type WorktreeJumpPalettePluginSearch = ReturnType<typeof useWorktreeJumpPalettePluginSearch>
