import { useId, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import RepoMultiCombobox from '@/components/ui/repo-multi-combobox'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { Repo } from '../../../src/shared/repo-types'

const meta = { title: 'Controls/Selections', parameters: { layout: 'padded' } } satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

function ProjectCheckbox({
  initial = false,
  disabled = false
}: {
  initial?: boolean | 'indeterminate'
  disabled?: boolean
}) {
  const id = useId()
  const [checked, setChecked] = useState(initial)
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={setChecked} disabled={disabled} />
      <Label htmlFor={id}>Select all workspaces</Label>
    </div>
  )
}

export const UncheckedCheckbox: Story = {
  render: () => <ProjectCheckbox />,
  async play({ canvas }) {
    const checkbox = canvas.getByRole('checkbox', { name: 'Select all workspaces' })
    await expect(checkbox).toBeVisible()
    await expect(checkbox).toHaveAttribute('aria-checked', 'false')
  }
}

export const CheckedCheckbox: Story = {
  render: () => <ProjectCheckbox initial />,
  async play({ canvas }) {
    await expect(canvas.getByRole('checkbox', { name: 'Select all workspaces' })).toBeChecked()
  }
}

export const MixedCheckbox: Story = {
  render: () => <ProjectCheckbox initial="indeterminate" />,
  async play({ canvas, userEvent }) {
    const checkbox = canvas.getByRole('checkbox', { name: 'Select all workspaces' })
    await expect(checkbox).toHaveAttribute('aria-checked', 'mixed')
    await userEvent.tab()
    await expect(checkbox).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect(checkbox).toBeChecked()
  }
}

export const DisabledCheckbox: Story = {
  render: () => <ProjectCheckbox initial disabled />,
  async play({ canvas }) {
    await expect(canvas.getByRole('checkbox', { name: 'Select all workspaces' })).toBeDisabled()
  }
}

function NotificationsSwitch({
  enabled = false,
  disabled = false,
  pending
}: {
  enabled?: boolean
  disabled?: boolean
  pending?: 'turning-on' | 'saving'
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <Switch id={id} defaultChecked={enabled} disabled={disabled} pending={pending} />
      <Label htmlFor={id}>Desktop notifications</Label>
    </div>
  )
}

export const SwitchOff: Story = {
  render: () => <NotificationsSwitch />,
  async play({ canvas, userEvent }) {
    const control = canvas.getByRole('switch', { name: 'Desktop notifications' })
    await expect(control).not.toBeChecked()
    await userEvent.click(control)
    await expect(control).toBeChecked()
  }
}

export const SwitchOn: Story = {
  render: () => <NotificationsSwitch enabled />,
  async play({ canvas }) {
    await expect(canvas.getByRole('switch', { name: 'Desktop notifications' })).toBeChecked()
  }
}

export const DisabledSwitch: Story = {
  render: () => <NotificationsSwitch disabled />,
  async play({ canvas }) {
    await expect(canvas.getByRole('switch', { name: 'Desktop notifications' })).toBeDisabled()
  }
}

export const PendingSwitch: Story = {
  render: () => <NotificationsSwitch enabled disabled pending="turning-on" />,
  async play({ canvas }) {
    const control = canvas.getByRole('switch', { name: 'Desktop notifications' })
    await expect(control).toBeVisible()
    await expect(control).toBeChecked()
    await expect(control).toHaveAttribute('aria-busy', 'true')
  }
}

export const SavingSwitch: Story = {
  render: () => <NotificationsSwitch disabled pending="saving" />,
  async play({ canvas }) {
    const control = canvas.getByRole('switch', { name: 'Desktop notifications' })
    await expect(control).toBeVisible()
    await expect(control).not.toBeChecked()
    await expect(control).toHaveAttribute('aria-busy', 'true')
  }
}

function WorkspaceSelect({
  disabled = false,
  invalid = false,
  initial,
  open = false
}: {
  disabled?: boolean
  invalid?: boolean
  initial?: string
  open?: boolean
}) {
  const id = useId()
  return (
    <div className="grid w-64 gap-2">
      <Label htmlFor={id}>Workspace layout</Label>
      <Select disabled={disabled} defaultOpen={open} defaultValue={initial}>
        <SelectTrigger
          id={id}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-hint` : undefined}
        >
          <SelectValue placeholder="Choose a layout" />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            <SelectLabel>Layouts</SelectLabel>
            <SelectItem value="split">Split view</SelectItem>
            <SelectItem value="stacked">Stacked view</SelectItem>
            <SelectItem value="grid" disabled>
              Grid view
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      {invalid ? (
        <p id={`${id}-hint`} className="text-sm text-destructive">
          Choose a workspace layout.
        </p>
      ) : null}
    </div>
  )
}

export const SelectPlaceholder: Story = {
  render: () => <WorkspaceSelect />,
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('combobox', { name: 'Workspace layout' })
    await expect(trigger).toHaveTextContent('Choose a layout')
    await userEvent.tab()
    await expect(trigger).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    const portal = within(canvasElement.ownerDocument.body)
    await userEvent.click(await portal.findByRole('option', { name: 'Stacked view' }))
    await expect(trigger).toHaveTextContent('Stacked view')
  }
}

export const SelectMenu: Story = {
  render: () => <WorkspaceSelect initial="split" open />,
  async play({ canvasElement }) {
    const portal = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(portal.getByRole('option', { name: 'Split view', selected: true })).toBeVisible()
    })
    await expect(portal.getByRole('option', { name: 'Grid view' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
  }
}

export const InvalidSelect: Story = {
  render: () => <WorkspaceSelect invalid />,
  async play({ canvas }) {
    const trigger = canvas.getByRole('combobox', { name: 'Workspace layout' })
    await expect(trigger).toBeInvalid()
    await expect(trigger).toHaveAccessibleDescription('Choose a workspace layout.')
  }
}

export const DisabledSelect: Story = {
  render: () => <WorkspaceSelect disabled initial="split" />,
  async play({ canvas }) {
    const trigger = canvas.getByRole('combobox', { name: 'Workspace layout' })
    await expect(trigger).toBeDisabled()
    await expect(trigger).toHaveTextContent('Split view')
  }
}

const projects: readonly Repo[] = [
  {
    id: 'desktop',
    displayName: 'Desktop',
    path: '/fixture/desktop',
    badgeColor: '#2563eb',
    addedAt: 0
  },
  {
    id: 'docs',
    displayName: 'Documentation',
    path: '/fixture/docs',
    badgeColor: '#16a34a',
    addedAt: 1
  },
  {
    id: 'mobile',
    displayName: 'Mobile',
    path: '/fixture/mobile',
    badgeColor: '#c026d3',
    addedAt: 2
  }
]

function ProjectSelection({ empty = false, all = false }: { empty?: boolean; all?: boolean }) {
  const repos = empty ? [] : projects
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(empty ? [] : all ? repos.map((repo) => repo.id) : ['desktop'])
  )
  return (
    <div className="w-64">
      <RepoMultiCombobox
        repos={repos}
        selected={selected}
        onChange={setSelected}
        onSelectAll={() => setSelected(new Set(repos.map((repo) => repo.id)))}
      />
    </div>
  )
}

export const RepositoryMultiCombobox: Story = {
  render: () => <ProjectSelection />,
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('combobox', { name: '' })
    await expect(trigger).toHaveTextContent(/^Desktop$/)
    await userEvent.click(trigger)
    const portal = within(canvasElement.ownerDocument.body)
    const query = await portal.findByPlaceholderText('Search projects...')
    await expect(
      await portal.findByRole('option', { name: 'Desktop /fixture/desktop' })
    ).toHaveAttribute('aria-disabled', 'true')
    await userEvent.type(query, 'unmatched')
    await waitFor(async () => {
      await expect(portal.getByText('No projects match your search.')).toBeVisible()
    })
    await userEvent.clear(query)
    await userEvent.type(query, 'Documentation')
    await userEvent.click(
      await portal.findByRole('option', { name: 'Documentation /fixture/docs' })
    )
    await expect(trigger).toHaveTextContent('Documentation')
    await userEvent.keyboard('{Escape}')
    await waitFor(async () => {
      await expect(portal.queryByPlaceholderText('Search projects...')).not.toBeInTheDocument()
    })
    await userEvent.click(trigger)
    await expect(await portal.findByPlaceholderText('Search projects...')).toHaveValue('')
  }
}

export const AllRepositoriesSelected: Story = {
  render: () => <ProjectSelection all />,
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('combobox', { name: '' })
    await expect(trigger).toBeVisible()
    await expect(trigger).toHaveTextContent(/^All projects$/)
    await userEvent.click(trigger)
    const all = await within(canvasElement.ownerDocument.body).findByRole('button', {
      name: 'All projects'
    })
    await userEvent.click(all)
    await expect(trigger).toHaveTextContent('Desktop')
    await userEvent.click(all)
    await expect(trigger).toHaveTextContent('All projects')
  }
}

export const NoRepositories: Story = {
  render: () => <ProjectSelection empty />,
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('combobox', { name: '' })
    await expect(trigger).toHaveTextContent(/^No projects$/)
    await userEvent.click(trigger)
    const portal = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(portal.getByText('No projects match your search.')).toBeVisible()
    })
  }
}

export const SingleToggleGroup: Story = {
  render: () => (
    <ToggleGroup type="single" variant="outline" defaultValue="list" aria-label="Workspace view">
      <ToggleGroupItem value="list">List</ToggleGroupItem>
      <ToggleGroupItem value="board">Board</ToggleGroupItem>
    </ToggleGroup>
  ),
  async play({ canvas, userEvent }) {
    const list = canvas.getByRole('radio', { name: 'List' })
    const board = canvas.getByRole('radio', { name: 'Board' })
    await expect(list).toBeChecked()
    await userEvent.click(board)
    await expect(board).toBeChecked()
    await expect(list).not.toBeChecked()
  }
}

export const MultipleToggleGroup: Story = {
  render: () => (
    <ToggleGroup
      type="multiple"
      variant="outline"
      defaultValue={['files']}
      aria-label="Workspace panels"
    >
      <ToggleGroupItem value="files">Files</ToggleGroupItem>
      <ToggleGroupItem value="terminal">Terminal</ToggleGroupItem>
      <ToggleGroupItem value="review" disabled>
        Review
      </ToggleGroupItem>
    </ToggleGroup>
  ),
  async play({ canvas, userEvent }) {
    const files = canvas.getByRole('button', { name: 'Files', pressed: true })
    const terminal = canvas.getByRole('button', { name: 'Terminal', pressed: false })
    await expect(canvas.getByRole('button', { name: 'Review' })).toBeDisabled()
    await userEvent.click(terminal)
    await expect(files).toHaveAttribute('aria-pressed', 'true')
    await expect(terminal).toHaveAttribute('aria-pressed', 'true')
  }
}
