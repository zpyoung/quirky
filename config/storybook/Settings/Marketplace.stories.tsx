import { useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import type { PluginMarketplaceHostListing } from '../../../src/preload/api-types'
import { PluginMarketplaceBrowser } from '@/components/settings/PluginMarketplaceBrowser'
import { PluginMarketplacePreviewDialog } from '@/components/settings/PluginMarketplacePreviewDialog'
import { PluginMarketplaceSourceDialog } from '@/components/settings/PluginMarketplaceSourceDialog'
import { storyEnvironment } from '../environment'
import {
  findVisiblePluginDialog,
  indexCommit,
  installedPlugin,
  listing,
  marketplacePreview,
  marketplaceSource,
  pending,
  PluginStoryHost,
  releaseCommit
} from './plugin-data'

type CatalogState = 'ready' | 'no-sources' | 'no-listings' | 'offline' | 'loading' | 'installed'

function Catalog({ state }: { state: CatalogState }) {
  const [installed, setInstalled] = useState(state === 'installed' ? [installedPlugin] : [])
  const failed = useRef(false)
  const sources = useRef(state === 'no-sources' ? [] : [marketplaceSource])
  return (
    <PluginStoryHost
      createMethods={() => ({
        listMarketplaces: async () => sources.current,
        listMarketplacePlugins: async () => {
          if (state === 'loading') {
            return pending<PluginMarketplaceHostListing[]>()
          }
          if (state === 'offline' && !failed.current) {
            failed.current = true
            throw new Error('Fixture marketplace unavailable')
          }
          return sources.current.length > 0 && state !== 'no-listings' ? [listing] : []
        },
        refreshMarketplaces: async () => sources.current,
        previewMarketplacePlugin: async (request) => {
          if (
            request.marketplaceSourceId !== listing.marketplaceSourceId ||
            request.pluginKey !== listing.pluginKey
          ) {
            throw new Error('Unknown fixture listing')
          }
          return marketplacePreview
        },
        previewMarketplaceUpdate: async ({ pluginKey }) => {
          if (pluginKey !== listing.pluginKey) {
            throw new Error('Unknown fixture plugin')
          }
          return marketplacePreview
        },
        installMarketplacePlugin: async (request) =>
          request.pluginKey === listing.pluginKey &&
          request.resolvedCommit === releaseCommit &&
          request.marketplaceSourceId === listing.marketplaceSourceId &&
          request.marketplaceCommit === indexCommit
            ? {
                ok: true,
                pluginKey: listing.pluginKey,
                version: marketplacePreview.manifest.version,
                contentHash: marketplacePreview.contentHash,
                consentFingerprint: marketplacePreview.consentFingerprint,
                resolvedCommit: releaseCommit
              }
            : { ok: false, error: 'Fixture source changed' },
        addMarketplace: async (source) => {
          const added = { ...marketplaceSource, source }
          sources.current = [added]
          return added
        },
        removeMarketplace: async ({ sourceId }) => {
          sources.current = sources.current.filter(({ id }) => id !== sourceId)
          return sources.current
        }
      })}
    >
      <PluginMarketplaceBrowser
        installedPlugins={installed}
        onInstalled={async () =>
          setInstalled([
            {
              ...installedPlugin,
              version: marketplacePreview.manifest.version,
              status: 'pending',
              source: {
                kind: 'marketplace',
                reference: `${listing.source.url}#${listing.source.ref}`,
                resolvedCommit: releaseCommit,
                contentHash: marketplacePreview.contentHash
              }
            }
          ])
        }
      />
    </PluginStoryHost>
  )
}

const meta = {
  title: 'Settings/Marketplace',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-5xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

export const CatalogListings: Story = {
  render: (_, { globals }) => {
    const { connection, data } = storyEnvironment(globals)
    const state =
      connection === 'offline' || data === 'error'
        ? 'offline'
        : data === 'empty'
          ? 'no-sources'
          : 'ready'
    return <Catalog key={state} state={state} />
  },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByRole('heading', { name: 'Review Notes' })).toBeVisible()
    const search = canvas.getByRole('textbox', { name: 'Search plugins' })
    await userEvent.type(search, 'missing-plugin')
    await expect(canvas.getByText('No matching plugins')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(search).toHaveValue('')
    await expect(canvas.getByRole('button', { name: 'Install' })).toBeVisible()
  }
}

export const CatalogWithoutSources: Story = {
  render: () => <Catalog state="no-sources" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('No marketplaces configured')).toBeVisible()
  }
}

export const EmptyMarketplace: Story = {
  render: () => <Catalog state="no-listings" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Nothing listed yet')).toBeVisible()
  }
}

export const CatalogLoading: Story = {
  render: () => <Catalog state="loading" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Loading marketplace plugins…')).toBeVisible()
  }
}

export const CatalogLoadFailed: Story = {
  render: () => <Catalog state="offline" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('Could not load marketplace plugins.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    await expect(await canvas.findByRole('button', { name: 'Install' })).toBeVisible()
    await expect(canvas.queryByText('Could not load marketplace plugins.')).not.toBeInTheDocument()
  }
}

export const InstallFromCatalog: Story = {
  render: () => <Catalog state="ready" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Install' }))
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(canvasElement, 'Review Notes')
    await expect(dialog.getByText('Requested access')).toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: 'Install plugin' }))
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await expect(await canvas.findByRole('button', { name: 'Check for update' })).toBeVisible()
  }
}

export const CheckForUpdate: Story = {
  render: () => <Catalog state="installed" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Check for update' }))
    const dialog = await findVisiblePluginDialog(canvasElement, 'Review Notes')
    await expect(dialog.getByRole('button', { name: 'Update plugin' })).toBeEnabled()
  }
}

function Preview({
  update = false,
  busy = false,
  current = false,
  failure = null
}: {
  update?: boolean
  busy?: boolean
  current?: boolean
  failure?: string | null
}) {
  const [open, setOpen] = useState(true)
  return (
    <PluginMarketplacePreviewDialog
      preview={open ? marketplacePreview : null}
      mode={update ? 'update' : 'install'}
      busy={busy}
      currentVersion={current}
      error={failure}
      onClose={() => setOpen(false)}
      onConfirm={() => setOpen(false)}
    />
  )
}

export const InstallPreview: Story = {
  render: () => <Preview />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(canvasElement, 'Review Notes')
    await expect(dialog.getByText('Community · fieldwork')).toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: 'Source' }))
    await waitFor(() => expect(body.getByText('Pinned commit')).toBeVisible())
    await expect(body.getByText(releaseCommit.slice(0, 10))).toBeVisible()
    await expect(body.getByText(indexCommit.slice(0, 10))).toBeVisible()
  }
}

export const UpdatePreview: Story = {
  render: () => <Preview update />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Review Notes')
    await expect(dialog.getByText('v1.4.0 · Fieldwork Catalog')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Update plugin' })).toBeEnabled()
  }
}

export const AlreadyCurrent: Story = {
  render: () => <Preview update current />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Review Notes')
    await expect(dialog.getByText('This exact plugin content is already installed.')).toBeVisible()
  }
}

export const ApplyingUpdate: Story = {
  render: () => <Preview update busy />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Review Notes')
    await expect(dialog.getByRole('button', { name: 'Update plugin' })).toBeDisabled()
  }
}

export const InstallFailed: Story = {
  render: () => (
    <Preview failure="Could not install this plugin. The reviewed source may have changed." />
  ),
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Review Notes')
    await expect(
      dialog.getByText('Could not install this plugin. The reviewed source may have changed.')
    ).toBeVisible()
  }
}

function Sources({ state }: { state: 'empty' | 'ready' | 'stale' }) {
  const [open, setOpen] = useState(true)
  const [sources, setSources] = useState(
    state === 'empty' ? [] : [{ ...marketplaceSource, stale: state === 'stale' }]
  )
  return (
    <PluginStoryHost
      createMethods={() => ({
        addMarketplace: async (source) => {
          const added = { ...marketplaceSource, source }
          setSources([added])
          return added
        },
        removeMarketplace: async () => {
          setSources([])
          return []
        },
        refreshMarketplaces: async () => {
          setSources([marketplaceSource])
          return [marketplaceSource]
        }
      })}
    >
      <PluginMarketplaceSourceDialog
        open={open}
        sources={sources}
        onOpenChange={setOpen}
        onChanged={async () => {}}
      />
    </PluginStoryHost>
  )
}

export const MarketplaceSources: Story = {
  render: () => <Sources state="ready" />,
  async play({ canvasElement, userEvent }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Marketplace sources')
    await expect(dialog.getByText('Fieldwork Catalog')).toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: 'Remove Fieldwork Catalog' }))
    await expect(await dialog.findByText('No marketplace sources configured.')).toBeVisible()
  }
}

export const AddMarketplaceSource: Story = {
  render: () => <Sources state="empty" />,
  async play({ canvasElement, userEvent }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Marketplace sources')
    await expect(dialog.getByText('No marketplace sources configured.')).toBeVisible()
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Git URL' }),
      marketplaceSource.source.url
    )
    await userEvent.click(dialog.getByRole('textbox', { name: 'Git ref' }))
    await userEvent.keyboard('{Enter}')
    await expect(await dialog.findByText('Fieldwork Catalog')).toBeVisible()
  }
}

export const CachedSource: Story = {
  render: () => <Sources state="stale" />,
  async play({ canvasElement, userEvent }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Marketplace sources')
    await expect(
      dialog.getByText('Refresh failed. Browsing the last valid cached index.')
    ).toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: 'Refresh Fieldwork Catalog' }))
    await waitFor(() =>
      expect(dialog.queryByText(/Browsing the last valid cached index/)).not.toBeInTheDocument()
    )
  }
}
