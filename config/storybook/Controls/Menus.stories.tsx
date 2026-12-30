import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fireEvent, waitFor, within } from 'storybook/test'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

const meta = { title: 'Controls/Menus', parameters: { layout: 'padded' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

function ViewOptions() {
  const [showHidden, setShowHidden] = useState(false)
  const [sort, setSort] = useState('Name')
  return (
    <div className="space-y-3">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">View options</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Files</DropdownMenuLabel>
          <DropdownMenuCheckboxItem checked={showHidden} onCheckedChange={setShowHidden}>
            Show hidden files
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={sort} onValueChange={setSort}>
            <DropdownMenuRadioItem value="Name">Sort by name</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="Modified">Sort by last modified</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled>
            Reveal selection<DropdownMenuShortcut>⌘⇧R</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <p role="status">
        {showHidden ? 'Hidden files shown' : 'Hidden files excluded'} · {sort}
      </p>
    </div>
  )
}

export const DropdownChoices: Story = {
  render: () => <ViewOptions />,
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('button', { name: 'View options' })
    await userEvent.tab()
    await expect(trigger).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    const menu = await page.findByRole('menu', { name: 'View options' })
    const hidden = within(menu).getByRole('menuitemcheckbox', { name: 'Show hidden files' })
    await expect(hidden).toHaveFocus()
    await expect(hidden).not.toBeChecked()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await waitFor(() => expect(canvas.getByRole('status')).toHaveTextContent('Hidden files shown'))
    await waitFor(() => expect(trigger).toHaveFocus())
    await userEvent.keyboard('{ArrowDown}')
    const reopenedMenu = await page.findByRole('menu', { name: 'View options' })
    await expect(
      within(reopenedMenu).getByRole('menuitemcheckbox', { name: 'Show hidden files' })
    ).toBeChecked()
    await expect(
      within(reopenedMenu).getByRole('menuitem', { name: /^Reveal selection\s?⌘⇧R$/ })
    ).toHaveAttribute('aria-disabled', 'true')
    const sort = await waitFor(async () => {
      const item = within(reopenedMenu).getByRole('menuitemradio', {
        name: 'Sort by last modified'
      })
      await expect(item).toBeVisible()
      return item
    })
    await userEvent.click(sort)
    await waitFor(() => expect(reopenedMenu).not.toBeInTheDocument())
    await waitFor(() => expect(canvas.getByRole('status')).toHaveTextContent('Modified'))
  }
}

export const NestedDropdown: Story = {
  render: () => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">File actions</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Copy as</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem>Relative path</DropdownMenuItem>
            <DropdownMenuItem>File name</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem variant="destructive" disabled>
          Delete locked file
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('button', { name: 'File actions' })
    await userEvent.tab()
    await userEvent.keyboard('{ArrowDown}')
    const submenu = await page.findByRole('menuitem', { name: 'Copy as' })
    await expect(submenu).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')
    await expect(await page.findByRole('menuitem', { name: 'Relative path' })).toHaveFocus()
    await userEvent.keyboard('{ArrowLeft}')
    await expect(submenu).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
  }
}

function FileContextActions() {
  const [wrap, setWrap] = useState('Off')
  return (
    <div className="space-y-3">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <Button variant="outline" aria-label="Preview README.md">
            README.md
          </Button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuLabel>Word wrap</ContextMenuLabel>
          <ContextMenuRadioGroup value={wrap} onValueChange={setWrap}>
            <ContextMenuRadioItem value="Off">Off</ContextMenuRadioItem>
            <ContextMenuRadioItem value="On">On</ContextMenuRadioItem>
          </ContextMenuRadioGroup>
          <ContextMenuSeparator />
          <ContextMenuItem disabled>
            Rename<ContextMenuShortcut>F2</ContextMenuShortcut>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <p role="status">Word wrap: {wrap}</p>
    </div>
  )
}

export const ContextChoices: Story = {
  render: () => <FileContextActions />,
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('button', { name: 'Preview README.md' })
    const bounds = trigger.getBoundingClientRect()
    fireEvent.contextMenu(trigger, { clientX: bounds.left, clientY: bounds.bottom })
    const menu = await page.findByRole('menu')
    await expect(within(menu).getByRole('menuitemradio', { name: 'Off' })).toBeChecked()
    const on = await waitFor(async () => {
      const item = within(menu).getByRole('menuitemradio', { name: 'On' })
      await expect(item).toBeVisible()
      return item
    })
    await userEvent.click(on)
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await waitFor(() => expect(canvas.getByRole('status')).toHaveTextContent('Word wrap: On'))
  }
}
