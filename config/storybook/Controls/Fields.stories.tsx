import { useId, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { Button } from '@/components/ui/button'
import { ColorPicker } from '@/components/ui/color-picker'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'

const meta = { title: 'Controls/Fields', parameters: { layout: 'padded' } } satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

function NotesField({
  disabled = false,
  invalid = false
}: {
  disabled?: boolean
  invalid?: boolean
}) {
  const id = useId()
  const hintId = `${id}-hint`
  return (
    <form className="group grid w-80 max-w-full gap-2" data-disabled={disabled || undefined}>
      <Label htmlFor={id}>Workspace notes</Label>
      <Textarea
        id={id}
        placeholder="Add notes for this workspace"
        defaultValue={disabled ? 'Notes from an archived workspace.' : undefined}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? hintId : undefined}
      />
      {invalid ? (
        <p id={hintId} className="text-sm text-destructive">
          Workspace notes are required.
        </p>
      ) : null}
      {!disabled && !invalid ? (
        <Button type="reset" variant="outline" className="justify-self-start">
          Reset notes
        </Button>
      ) : null}
    </form>
  )
}

export const LabeledTextarea: Story = {
  render: () => <NotesField />,
  async play({ canvas, userEvent }) {
    const notes = canvas.getByRole('textbox', { name: 'Workspace notes' })
    await userEvent.click(canvas.getByText('Workspace notes'))
    await expect(notes).toHaveFocus()
    await userEvent.keyboard('Review changes{Enter}Run checks')
    await expect(notes).toHaveValue('Review changes\nRun checks')
    await userEvent.click(canvas.getByRole('button', { name: 'Reset notes' }))
    await expect(notes).toHaveValue('')
  }
}

export const CodeTextarea: Story = {
  render: () => (
    <div className="grid w-80 max-w-full gap-2">
      <Label htmlFor="workspace-command">Setup command</Label>
      <Textarea id="workspace-command" variant="code" defaultValue="pnpm install" />
    </div>
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Setup command' })).toHaveValue('pnpm install')
  }
}

export const CellTextarea: Story = {
  render: () => (
    <div className="h-16 w-80 max-w-full rounded-md border border-input">
      <Textarea aria-label="Environment value" variant="cell" defaultValue="development" />
    </div>
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Environment value' })).toHaveValue(
      'development'
    )
  }
}

export const InvalidTextarea: Story = {
  render: () => <NotesField invalid />,
  async play({ canvas }) {
    const notes = canvas.getByRole('textbox', { name: 'Workspace notes' })
    await expect(notes).toBeInvalid()
    await expect(notes).toHaveAccessibleDescription('Workspace notes are required.')
    await expect(canvas.getByText('Workspace notes are required.')).toBeVisible()
  }
}

export const DisabledTextarea: Story = {
  render: () => <NotesField disabled />,
  async play({ canvas }) {
    const notes = canvas.getByRole('textbox', { name: 'Workspace notes' })
    await expect(notes).toBeDisabled()
    await expect(notes).toHaveValue('Notes from an archived workspace.')
  }
}

function ProjectColor({ open = false }: { open?: boolean }) {
  const [color, setColor] = useState('#2563eb')
  return <ColorPicker label="Project color" value={color} onChange={setColor} defaultOpen={open} />
}

export const ColorSwatch: Story = {
  render: () => <ProjectColor />,
  async play({ canvas }) {
    const swatch = canvas.getByRole('button', { name: 'Project color' })
    await expect(swatch).toHaveTextContent(/#2563eb/i)
    await expect(swatch).toHaveAttribute('aria-expanded', 'false')
  }
}

export const ColorEditor: Story = {
  render: () => <ProjectColor open />,
  async play({ canvas, canvasElement, userEvent }) {
    const portal = within(canvasElement.ownerDocument.body)
    const hex = await portal.findByRole('textbox', { name: 'Hex' })
    await expect(hex).toHaveValue('#2563eb')
    await userEvent.clear(hex)
    await userEvent.type(hex, 'invalid')
    await expect(hex).toBeInvalid()
    await expect(portal.getByText('Invalid hex color.')).toBeVisible()
    await userEvent.clear(hex)
    await userEvent.type(hex, '#16a34a')
    await expect(hex).toBeValid()
    await userEvent.keyboard('{Escape}')
    const swatch = canvas.getByRole('button', { name: 'Project color' })
    await expect(swatch).toHaveAttribute('aria-expanded', 'false')
    await expect(swatch).toHaveTextContent(/#16a34a/i)
  }
}

export const KeyboardSlider: Story = {
  render: () => (
    <Slider className="max-w-80" thumbLabels={['Terminal opacity']} defaultValue={[50]} step={5} />
  ),
  async play({ canvas, userEvent }) {
    const slider = canvas.getByRole('slider', { name: 'Terminal opacity' })
    await userEvent.tab()
    await expect(slider).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')
    await expect(slider).toHaveAttribute('aria-valuenow', '55')
  }
}

function ZoomRange() {
  const [range, setRange] = useState([25, 75])
  return (
    <Slider
      className="max-w-80"
      value={range}
      onValueChange={setRange}
      thumbLabels={['Minimum zoom', 'Maximum zoom']}
      thumbValueLabels={range.map((value) => `${value} percent`)}
    />
  )
}

export const RangeSlider: Story = {
  render: () => <ZoomRange />,
  async play({ canvas }) {
    await expect(canvas.getByRole('slider', { name: 'Minimum zoom' })).toHaveAttribute(
      'aria-valuetext',
      '25 percent'
    )
    await expect(canvas.getByRole('slider', { name: 'Maximum zoom' })).toHaveAttribute(
      'aria-valuetext',
      '75 percent'
    )
  }
}

export const DisabledSlider: Story = {
  render: () => (
    <Slider className="max-w-80" thumbLabels={['Terminal opacity']} defaultValue={[50]} disabled />
  ),
  async play({ canvas, userEvent }) {
    const slider = canvas.getByRole('slider', { name: 'Terminal opacity' })
    await userEvent.tab()
    await expect(slider).not.toHaveFocus()
    await expect(slider).toHaveAttribute('aria-valuenow', '50')
  }
}
