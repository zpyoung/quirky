import { useCallback } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import ArtifactsPage from '@/components/artifacts/ArtifactsPage'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { usePluginPanelDialogStore } from '@/store/plugin-panel-dialog'
import type { PluginHostListEntry } from '../../../src/preload/api/plugin-host-api'
import type { LocalArtifact } from '../../../src/shared/local-artifacts'
import { storyEnvironment } from '../environment'
import { installToolApi, useToolFixture } from './file-data'

const traceName = 'Atlas routing trace.json'
const screenshotName = 'Atlas dashboard.png'
const artifacts: LocalArtifact[] = [
  {
    entry: 'routing-trace.json',
    revision: 'r1',
    name: traceName,
    type: 'json',
    size: 1840,
    updatedAt: 1798495200000,
    expiresAt: null
  },
  {
    entry: 'dashboard.png',
    revision: 'r2',
    name: screenshotName,
    type: 'png',
    size: 42100,
    updatedAt: 1798491600000,
    expiresAt: null
  }
]

const reviewer: PluginHostListEntry = {
  pluginKey: 'storybook/resources',
  consentFingerprint: null,
  name: 'Project Resources',
  version: '1.0.0',
  publisher: 'Storybook',
  status: 'idle',
  needsReconsent: false,
  isDev: false,
  generation: 'storybook',
  official: true,
  bundled: true,
  capabilities: [],
  panels: [
    {
      id: 'review',
      title: 'Save to Project Resources',
      tabKey: 'plugin:storybook/resources/review'
    }
  ],
  captureReview: { panel: 'review', title: 'Save to Project Resources', recordsFrom: [] },
  projectScopes: ['atlas'],
  commands: [],
  hasWorker: false,
  restarts: 0
}

type ArtifactsArgs = {
  listing?: 'typical' | 'empty' | 'pending' | 'denied' | 'unavailable'
  capture?: boolean
  changedOnTrash?: boolean
}

function ArtifactsFixture({
  listing = 'typical',
  capture = false,
  changedOnTrash = false
}: ArtifactsArgs) {
  const setup = useCallback(() => {
    let remaining = listing === 'empty' ? [] : artifacts.slice()
    let attempted = false
    const restoreApi = installToolApi({
      localArtifacts: {
        list: async () => {
          if (listing === 'pending') {
            return new Promise<never>(() => {})
          }
          if (!attempted) {
            attempted = true
            if (listing === 'denied') {
              return { status: 'permission-denied' }
            }
            if (listing === 'unavailable') {
              throw new Error('Artifact index unavailable')
            }
          }
          return { status: 'ok', artifacts: remaining }
        },
        reveal: async () => {},
        openFolder: async () => {},
        trash: async (batch) => {
          if (changedOnTrash) {
            return { deleted: 0, failure: 'changed' }
          }
          const previousCount = remaining.length
          remaining = remaining.filter(
            (artifact) =>
              !batch.some(
                ({ entry, revision }) => entry === artifact.entry && revision === artifact.revision
              )
          )
          const deleted = previousCount - remaining.length
          return { deleted, failure: deleted === batch.length ? null : 'changed' }
        }
      },
      plugins: {
        offerCapture: async () => ({ captureId: 'storybook-capture' }),
        discardCapture: async () => {}
      }
    })
    const { plugins } = usePluginPanelsStore.getState()
    usePluginPanelsStore.setState({ plugins: capture ? [reviewer] : [] })
    return () => {
      const dialog = usePluginPanelDialogStore.getState()
      if (dialog.request?.pluginKey === reviewer.pluginKey) {
        dialog.close(dialog.request.id)
      }
      usePluginPanelsStore.setState({ plugins })
      restoreApi()
    }
  }, [listing, capture, changedOnTrash])
  const ready = useToolFixture(setup)
  return <div className="h-[540px] bg-background text-foreground">{ready && <ArtifactsPage />}</div>
}

const meta = {
  title: 'Tools/Artifacts',
  component: ArtifactsFixture,
  render: (args, { globals }) => {
    const { data } = storyEnvironment(globals)
    const listing =
      args.listing ?? (data === 'empty' ? 'empty' : data === 'error' ? 'unavailable' : 'typical')
    return (
      <ArtifactsFixture
        key={`${listing}:${args.capture}:${args.changedOnTrash}`}
        {...args}
        listing={listing}
      />
    )
  }
} satisfies Meta<ArtifactsArgs>
export default meta

type Story = StoryObj<typeof meta>

export const SelectionAndReset: Story = {
  args: { listing: 'typical' },
  play: async ({ canvas, userEvent }) => {
    const trace = await canvas.findByRole('checkbox', { name: `Select ${traceName}` })
    await userEvent.click(trace)
    await userEvent.click(canvas.getByRole('checkbox', { name: `Select ${screenshotName}` }))
    await expect(canvas.getByRole('button', { name: 'Delete' })).toBeEnabled()
    await expect(trace).toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear' }))
    await expect(trace).not.toBeChecked()
    const search = canvas.getByRole('searchbox', { name: 'Search artifacts' })
    await userEvent.type(search, 'unmatched')
    await expect(canvas.getByText('No matching artifacts')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search and filters' }))
    await expect(canvas.getByText(screenshotName)).toBeVisible()
  }
}

export const CaptureAvailable: Story = {
  args: { listing: 'typical', capture: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('checkbox', { name: `Select ${traceName}` }))
    const capture = canvas.getByRole('button', { name: 'Save to Project Resources' })
    await expect(capture).toBeVisible()
    await userEvent.click(capture)
    await waitFor(async () => {
      await expect(usePluginPanelDialogStore.getState().request?.captureId).toBe(
        'storybook-capture'
      )
    })
    const { request, close } = usePluginPanelDialogStore.getState()
    if (request) {
      close(request.id)
    }
    await expect(canvas.getByRole('checkbox', { name: `Select ${traceName}` })).toBeChecked()
  }
}

export const TrashSelected: Story = {
  args: { listing: 'typical' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const selection = await canvas.findByRole('checkbox', { name: `Select ${traceName}` })
    await userEvent.click(selection)
    const remove = canvas.getByRole('button', { name: 'Delete' })
    await userEvent.click(remove)
    const dialog = await page.findByRole('dialog', { name: 'Delete selected artifacts?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await expect(selection).toBeChecked()
    await userEvent.click(remove)
    await userEvent.click(
      within(await page.findByRole('dialog')).getByRole('button', { name: 'Delete' })
    )
    await expect(await canvas.findByText('Moved 1 artifact to Trash.')).toBeInTheDocument()
    await expect(canvas.queryByText(traceName)).not.toBeInTheDocument()
    await expect(canvas.getByText(screenshotName)).toBeVisible()
  }
}

export const ChangedBeforeTrash: Story = {
  args: { listing: 'typical', changedOnTrash: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(await canvas.findByRole('checkbox', { name: `Select ${traceName}` }))
    await userEvent.click(canvas.getByRole('button', { name: 'Delete' }))
    const dialog = within(await page.findByRole('dialog', { name: 'Delete selected artifacts?' }))
    await userEvent.click(dialog.getByRole('button', { name: 'Delete' }))
    await expect(await canvas.findByText(/because it changed or is missing/)).toBeVisible()
    await expect(canvas.getByText(traceName)).toBeVisible()
  }
}

export const EmptyLibrary: Story = {
  args: { listing: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No artifacts')).toBeVisible()
  }
}

export const LoadingLibrary: Story = {
  args: { listing: 'pending' },
  play: async ({ canvas }) => {
    const loading = await canvas.findByText('Loading artifacts')
    await expect(loading.closest('[role="status"]')).toBeVisible()
  }
}

export const PermissionDenied: Story = {
  args: { listing: 'denied' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/permission denied/i)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText(traceName)).toBeVisible()
  }
}

export const Unavailable: Story = {
  args: { listing: 'unavailable' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Could not read the artifacts folder.')).toBeVisible()
  }
}
