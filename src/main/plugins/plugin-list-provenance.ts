import type { PluginLockfile } from '../../shared/plugins/plugin-install-lockfile'
import {
  isOfficialMarketplaceGitSource,
  isOfficialOrganizationGitSource,
  isOfficialPluginIdentity
} from '../../shared/plugins/plugin-marketplace'
import type { PluginListEntry } from './plugin-list-projection'

/** Where a listed plugin's bytes came from, and the trust badges that follow from it. */
export function pluginListProvenance(
  lock: PluginLockfile,
  pluginKey: string,
  isDev: boolean,
  contentHash: string | null
): Pick<PluginListEntry, 'official' | 'bundled' | 'source'> {
  const candidate = lock.plugins[pluginKey]
  // Why: never show provenance for bytes other than the current executable
  // identity. Dev overrides execute outside the immutable installed tree and
  // must never inherit the shadowed install's pinned-source attribution.
  const lockEntry =
    candidate && !isDev && contentHash !== null && candidate.contentHash === contentHash
      ? candidate
      : undefined
  if (!lockEntry) {
    return { official: false, bundled: false }
  }
  const { source } = lockEntry
  const bundled = source.kind === 'bundled'
  const official =
    bundled ||
    (source.kind === 'marketplace' &&
      isOfficialPluginIdentity(pluginKey) &&
      isOfficialMarketplaceGitSource(source.marketplace.url) &&
      isOfficialOrganizationGitSource(source.plugin.url))
  return {
    official,
    bundled,
    source: {
      kind: source.kind,
      reference:
        source.kind === 'local-path'
          ? source.path
          : source.kind === 'git'
            ? source.url
            : source.kind === 'marketplace'
              ? source.plugin.url
              : `bundled:${source.bundleId}`,
      resolvedCommit: lockEntry.resolvedCommit,
      contentHash: lockEntry.contentHash,
      ...(source.kind === 'marketplace'
        ? {
            marketplace: {
              reference: source.marketplace.url,
              resolvedCommit: source.marketplace.resolvedCommit
            }
          }
        : {})
    }
  }
}
