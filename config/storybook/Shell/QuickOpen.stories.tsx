import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import QuickOpen from '@/components/QuickOpen'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  PaletteBridgeSetup,
  quickOpenFixture,
  quickOpenLoadError,
  usePaletteFixture,
  type FileScene
} from './palette-data'

type Args = { scene: FileScene }

function QuickOpenPreview({ scene, environment }: Args & { environment: StoryEnvironment }) {
  const [opened, setOpened] = useState<string | null>(null)
  const [fixture] = useState(() => quickOpenFixture(scene, environment, setOpened))
  const ready = usePaletteFixture(() => fixture)
  const [bridgeReady, setBridgeReady] = useState(false)
  return (
    <>
      {ready && bridgeReady ? (
        <>
          <Button variant="outline" onClick={() => useAppStore.getState().openModal('quick-open')}>
            Go to file…
          </Button>
          {opened ? <output className="ml-3 text-sm">Opened {opened}</output> : null}
          <QuickOpen />
        </>
      ) : null}
      {/* Keep the bridge installed until Quick Open's passive cleanup cancels its file scan. */}
      <PaletteBridgeSetup bridge={fixture.bridge} onReady={setBridgeReady} />
    </>
  )
}

const meta: Meta<Args> = {
  title: 'Shell/Quick Open',
  render: ({ scene }, { globals }) => {
    const environment = storyEnvironment(globals)
    return (
      <QuickOpenPreview
        key={JSON.stringify([scene, environment])}
        scene={scene}
        environment={environment}
      />
    )
  }
}
export default meta
type Story = StoryObj<Args>

async function fileDialog(canvasElement: HTMLElement) {
  const page = within(canvasElement.ownerDocument.body)
  return within(await page.findByRole('dialog', { name: 'Go to file' }))
}

export const Files: Story = {
  args: { scene: 'files' },
  play: async ({ canvasElement }) => {
    const dialog = await fileDialog(canvasElement)
    await waitFor(() => expect(dialog.getByRole('option', { name: /alpha\.ts/ })).toBeVisible())
    await expect(dialog.getByRole('option', { name: /overview\.md/ })).toHaveTextContent('docs')
  }
}

export const Search: Story = {
  args: { scene: 'search' },
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await fileDialog(canvasElement)
    await dialog.findByRole('option', { name: /alpha\.ts/ })
    await userEvent.type(dialog.getByRole('combobox'), 'beta')
    await expect(await dialog.findByRole('option', { name: /beta\.ts/ })).toBeVisible()
    await expect(dialog.queryByRole('option', { name: /alpha\.ts/ })).not.toBeInTheDocument()
  }
}

export const NoMatch: Story = {
  args: { scene: 'no-match' },
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await fileDialog(canvasElement)
    await dialog.findByRole('option', { name: /alpha\.ts/ })
    await userEvent.type(dialog.getByRole('combobox'), 'missing-file.zzz')
    await expect(await dialog.findByText('No matching files.')).toBeVisible()
    await expect(dialog.queryAllByRole('option')).toHaveLength(0)
  }
}

export const KeyboardSelection: Story = {
  args: { scene: 'selection' },
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await fileDialog(canvasElement)
    const input = dialog.getByRole('combobox')
    await dialog.findByRole('option', { name: /alpha\.ts/ })
    await userEvent.type(input, 'src/')
    const alpha = await dialog.findByRole('option', { name: /alpha\.ts/ })
    await waitFor(() => expect(alpha).toHaveAttribute('aria-selected', 'true'))
    await userEvent.keyboard('{ArrowDown}')
    await expect(dialog.getByRole('option', { name: /beta\.ts/ })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await userEvent.keyboard('{Enter}')
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await expect(page.getByText('Opened src/beta.ts')).toBeVisible()
    await userEvent.click(page.getByRole('button', { name: 'Go to file…' }))
    const reopened = await fileDialog(canvasElement)
    await expect(reopened.getByRole('combobox')).toHaveValue('')
    await waitFor(() =>
      expect(reopened.getByRole('option', { name: /overview\.md/ })).toBeVisible()
    )
  }
}

export const Loading: Story = {
  args: { scene: 'loading' },
  play: async ({ canvasElement }) => {
    const dialog = await fileDialog(canvasElement)
    await waitFor(() => expect(dialog.getByText('Loading files...')).toBeVisible())
  }
}

export const ListingUnavailable: Story = {
  args: { scene: 'unavailable' },
  play: async ({ canvasElement }) => {
    const dialog = await fileDialog(canvasElement)
    await waitFor(() => expect(dialog.getByText(quickOpenLoadError)).toBeVisible())
  }
}

const attemptRestrictedFile: NonNullable<Story['play']> = async ({ canvasElement, userEvent }) => {
  const dialog = await fileDialog(canvasElement)
  await userEvent.click(await dialog.findByRole('option', { name: /overview\.md/ }))
  await expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Permission denied opening this file.'
  )
}

export const PermissionDenied: Story = {
  args: { scene: 'open-failed' },
  play: attemptRestrictedFile
}

export const RetryOpen: Story = {
  args: { scene: 'open-failed' },
  play: async (context) => {
    await attemptRestrictedFile(context)
    const { canvasElement, userEvent } = context
    const dialog = await fileDialog(canvasElement)
    await userEvent.click(dialog.getByRole('option', { name: /overview\.md/ }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await expect(within(canvasElement).getByText('Opened docs/overview.md')).toBeVisible()
  }
}
