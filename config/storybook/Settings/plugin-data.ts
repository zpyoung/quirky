import { createElement, Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import type {
  PluginHostListEntry,
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../src/preload/api-types'
import type { PluginsApi } from '../../../src/preload/api/plugin-host-api'
import { pluginManifestSchema } from '../../../src/shared/plugins/plugin-manifest'

export const pluginKey = 'fieldwork.review-notes'
export const indexCommit = 'b'.repeat(40)
export const releaseCommit = 'a'.repeat(40)
export const releaseHash = 'c'.repeat(64)
export const localPath = '/storybook/plugins/review-notes'
export const pluginRepository = 'https://git.example.invalid/fieldwork/review-notes.git'

export const marketplaceSource: PluginMarketplaceHostSourceState = {
  id: 'fieldwork-catalog',
  source: { kind: 'git', url: 'https://git.example.invalid/fieldwork/catalog.git', ref: 'main' },
  addedAt: 1767225600000,
  marketplace: {
    name: 'Fieldwork Catalog',
    owner: 'Fieldwork',
    resolvedCommit: indexCommit,
    fetchedAt: 1767225600000
  },
  stale: false,
  official: false
}

export const listing: PluginMarketplaceHostListing = {
  marketplaceSourceId: marketplaceSource.id,
  marketplaceName: 'Fieldwork Catalog',
  marketplaceOwner: 'Fieldwork',
  marketplaceCommit: indexCommit,
  pluginKey,
  source: { kind: 'git', url: pluginRepository, ref: 'v1.4.0' },
  description: 'Keep review notes alongside your project.',
  categories: ['productivity'],
  official: false,
  bundled: false
}

export const marketplacePreview: PluginMarketplaceHostInstallPreview = {
  ...listing,
  resolvedCommit: releaseCommit,
  contentHash: releaseHash,
  consentFingerprint: 'review-notes-1.4-permissions',
  manifest: pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 1,
    id: 'review-notes',
    publisher: 'fieldwork',
    name: 'Review Notes',
    version: '1.4.0',
    description: listing.description,
    engines: { quirky: '>=1.0.0' },
    capabilities: [{ kind: 'storage' }, { kind: 'workspace:read' }]
  })
}

export const installedPlugin: PluginHostListEntry = {
  pluginKey,
  name: 'Review Notes',
  version: '1.3.0',
  publisher: 'fieldwork',
  description: listing.description,
  status: 'idle',
  needsReconsent: false,
  consentFingerprint: 'review-notes-1.3-permissions',
  isDev: false,
  official: false,
  bundled: false,
  pluginApi: 2,
  capabilities: [{ kind: 'storage', description: 'Keep review notes on this host' }],
  panels: [],
  commands: [],
  hasWorker: false,
  restarts: 0,
  projectScopes: ['atlas'],
  projectAccess: { fixed: false, autoGrantFuture: false },
  previousRevision: '1.2.0',
  source: {
    kind: 'marketplace',
    reference: `${pluginRepository}#v1.3.0`,
    resolvedCommit: 'd'.repeat(40),
    contentHash: 'e'.repeat(64),
    marketplace: { reference: listing.marketplaceName, resolvedCommit: indexCommit }
  }
}

export function pending<T>(): Promise<T> {
  return new Promise<T>(() => {})
}

export function findVisiblePluginDialog(canvasElement: HTMLElement, name?: string) {
  const body = within(canvasElement.ownerDocument.body)
  return waitFor(async () => {
    const dialog = body.getByRole('dialog', { name })
    await expect(dialog).toBeVisible()
    return within(dialog)
  })
}

function RestorePluginStoryApi({ restore }: { restore: { current: (() => void) | null } }) {
  useEffect(() => () => restore.current?.(), [restore])
  return null
}

export function PluginStoryHost({
  createMethods,
  getRuntimeStatus,
  children
}: {
  createMethods: () => Partial<PluginsApi>
  getRuntimeStatus?: Window['api']['runtime']['getStatus']
  children: ReactNode
}): ReactNode {
  const [methods] = useState(createMethods)
  const [ready, setReady] = useState(false)
  const restore = useRef<(() => void) | null>(null)
  useEffect(() => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
    const api = window.api
    const storyApi = {
      ...api,
      plugins: { ...api?.plugins, ...methods },
      ...(getRuntimeStatus && { runtime: { ...api?.runtime, getStatus: getRuntimeStatus } })
    }
    Object.defineProperty(window, 'api', { configurable: true, writable: true, value: storyApi })
    restore.current = () => {
      if (window.api !== storyApi) {
        return
      }
      if (descriptor) {
        Object.defineProperty(window, 'api', descriptor)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
    setReady(true)
  }, [getRuntimeStatus, methods])
  return createElement(
    Fragment,
    null,
    ready ? children : null,
    // Run restoration after the consumers' effect cleanups.
    createElement(RestorePluginStoryApi, { restore })
  )
}
