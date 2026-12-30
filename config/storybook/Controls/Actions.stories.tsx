import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { Bold, Copy, Loader2 } from 'lucide-react'
import { expect, within } from 'storybook/test'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Toggle } from '@/components/ui/toggle'

const meta = { title: 'Controls/Actions', parameters: { layout: 'padded' } } satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

function SaveAction() {
  const [saved, setSaved] = useState(false)
  return (
    <div className="flex items-center gap-3">
      <Button type="button" onClick={() => setSaved(true)}>
        Save workspace
      </Button>
      {saved ? (
        <span role="status" className="text-sm">
          Workspace saved.
        </span>
      ) : null}
    </div>
  )
}

export const PrimaryButton: Story = {
  render: () => <SaveAction />,
  async play({ canvas, userEvent }) {
    const save = canvas.getByRole('button', { name: 'Save workspace' })
    await userEvent.tab()
    await expect(save).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByRole('status')).toHaveTextContent('Workspace saved.')
  }
}

export const ButtonVariants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="secondary">
        Cancel
      </Button>
      <Button type="button" variant="outline">
        Rename
      </Button>
      <Button type="button" variant="ghost">
        Dismiss
      </Button>
      <Button type="button" variant="link">
        Show details
      </Button>
      <Button type="button" variant="warning">
        Force stop
      </Button>
      <Button type="button" variant="destructive">
        Delete workspace
      </Button>
      <Button type="button" variant="destructive-chip" size="chip">
        Rename failed
      </Button>
    </div>
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Force stop' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Delete workspace' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Rename failed' })).toBeVisible()
  }
}

export const IconButton: Story = {
  render: () => (
    <Button
      type="button"
      size="icon-sm"
      variant="muted-field-icon"
      aria-label="Copy workspace path"
    >
      <Copy aria-hidden="true" />
    </Button>
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Copy workspace path' })).toBeVisible()
  }
}

export const DisabledButton: Story = {
  render: () => (
    <Button type="button" disabled>
      Save workspace
    </Button>
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Save workspace' })).toBeDisabled()
  }
}

export const BusyButton: Story = {
  render: () => (
    <Button type="button" disabled aria-busy="true">
      <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
      Saving workspace…
    </Button>
  ),
  async play({ canvas }) {
    const saving = canvas.getByRole('button', { name: 'Saving workspace…', busy: true })
    await expect(saving).toBeVisible()
    await expect(saving).toBeDisabled()
  }
}

function GroupedZoom({ orientation }: { orientation: 'horizontal' | 'vertical' }) {
  const [zoom, setZoom] = useState(100)
  return (
    <div className="grid w-fit gap-2">
      <ButtonGroup orientation={orientation} aria-label="Zoom controls">
        <Button type="button" variant="outline" onClick={() => setZoom(zoom - 10)}>
          Zoom out
        </Button>
        <Button type="button" variant="outline" onClick={() => setZoom(100)}>
          Reset zoom
        </Button>
        <Button type="button" variant="outline" onClick={() => setZoom(zoom + 10)}>
          Zoom in
        </Button>
      </ButtonGroup>
      <output className="text-sm tabular-nums" aria-label="Current zoom">
        {zoom}%
      </output>
    </div>
  )
}

export const HorizontalButtonGroup: Story = {
  render: () => <GroupedZoom orientation="horizontal" />,
  async play({ canvas, userEvent }) {
    const group = within(canvas.getByRole('group', { name: 'Zoom controls' }))
    const current = canvas.getByRole('status', { name: 'Current zoom' })
    await userEvent.click(group.getByRole('button', { name: 'Zoom in' }))
    await expect(current).toHaveTextContent('110%')
    await userEvent.click(group.getByRole('button', { name: 'Reset zoom' }))
    await expect(current).toHaveTextContent('100%')
  }
}

export const VerticalButtonGroup: Story = {
  render: () => <GroupedZoom orientation="vertical" />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('group', { name: 'Zoom controls' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Zoom out' }))
    await expect(canvas.getByRole('status', { name: 'Current zoom' })).toHaveTextContent('90%')
  }
}

function BoldToggle({
  pressed = false,
  disabled = false
}: {
  pressed?: boolean
  disabled?: boolean
}) {
  return (
    <Toggle variant="outline" defaultPressed={pressed} disabled={disabled} aria-label="Bold">
      <Bold aria-hidden="true" />
    </Toggle>
  )
}

export const UnpressedToggle: Story = {
  render: () => <BoldToggle />,
  async play({ canvas, userEvent }) {
    const bold = canvas.getByRole('button', { name: 'Bold', pressed: false })
    await userEvent.tab()
    await expect(bold).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect(bold).toHaveAttribute('aria-pressed', 'true')
  }
}

export const PressedToggle: Story = {
  render: () => <BoldToggle pressed />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Bold', pressed: true })).toBeVisible()
  }
}

export const DisabledToggle: Story = {
  render: () => <BoldToggle disabled />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Bold' })).toBeDisabled()
  }
}
