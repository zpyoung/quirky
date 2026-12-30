import { useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Button } from '@/components/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Popover, PopoverArrow, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger
} from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const meta = { title: 'Controls/Overlays', parameters: { layout: 'padded' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const ConfirmationDialog: Story = {
  render: () => (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">Review changes</Button>
      </DialogTrigger>
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle>Discard draft?</DialogTitle>
          <DialogDescription>Changes to this draft have not been saved.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Keep editing</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('button', { name: 'Review changes' })
    await userEvent.tab()
    await expect(trigger).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    const dialog = await page.findByRole('dialog', { name: 'Discard draft?' })
    await expect(within(dialog).getByRole('button', { name: 'Keep editing' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
  }
}

export const DetailsSheet: Story = {
  render: () => (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline">Show details</Button>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Workspace details</SheetTitle>
          <SheetDescription>Changes stay on this machine.</SheetDescription>
        </SheetHeader>
        <div className="px-4">
          <SheetClose asChild>
            <Button variant="outline">Done</Button>
          </SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('button', { name: 'Show details' })
    await userEvent.click(trigger)
    const page = within(canvasElement.ownerDocument.body)
    const sheet = await waitFor(async () => {
      const dialog = page.getByRole('dialog', { name: 'Workspace details' })
      await expect(within(dialog).getByText('Changes stay on this machine.')).toBeVisible()
      return dialog
    })
    await userEvent.click(within(sheet).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
  }
}

function WorkspaceCommand({ query = '' }: { query?: string }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState(query)
  const [selected, setSelected] = useState('No command run')
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <div className="space-y-3">
      <Button
        ref={trigger}
        variant="outline"
        onClick={() => {
          setSearch(query)
          setOpen(true)
        }}
      >
        Search commands
      </Button>
      <p role="status">{selected}</p>
      <CommandDialog
        title="Workspace commands"
        open={open}
        onOpenChange={setOpen}
        commandProps={{ label: 'Filter commands' }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
        }}
      >
        <CommandInput value={search} onValueChange={setSearch} placeholder="Type a command…" />
        <CommandList>
          <CommandEmpty>No matching commands.</CommandEmpty>
          <CommandGroup heading="Workspace">
            <CommandItem
              onSelect={() => {
                setSelected('Workspace overview selected')
                setOpen(false)
              }}
            >
              Open workspace overview
            </CommandItem>
            <CommandItem disabled>Publish workspace</CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </div>
  )
}

export const CommandSelection: Story = {
  render: () => <WorkspaceCommand />,
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('button', { name: 'Search commands' })
    await userEvent.click(trigger)
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Workspace commands'
    })
    const input = within(dialog).getByRole('combobox', { name: 'Filter commands' })
    await expect(input).toHaveFocus()
    await expect(within(dialog).getByRole('option', { name: 'Publish workspace' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await userEvent.type(input, 'overview')
    await waitFor(() =>
      expect(within(dialog).getByRole('option', { name: 'Open workspace overview' })).toBeVisible()
    )
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() =>
      expect(canvas.getByRole('status')).toHaveTextContent('Workspace overview selected')
    )
    await waitFor(() => expect(trigger).toHaveFocus())
  }
}

export const CommandNoResults: Story = {
  render: () => <WorkspaceCommand query="no such command" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Search commands' }))
    const page = within(canvasElement.ownerDocument.body)
    const commands = await waitFor(async () => {
      const dialog = within(page.getByRole('dialog', { name: 'Workspace commands' }))
      await expect(dialog.getByText('No matching commands.')).toBeVisible()
      return dialog
    })
    await userEvent.clear(commands.getByRole('combobox', { name: 'Filter commands' }))
    await waitFor(() =>
      expect(commands.getByRole('option', { name: 'Open workspace overview' })).toBeVisible()
    )
  }
}

export const HoverPreview: Story = {
  render: () => (
    <HoverCard openDelay={0} closeDelay={0}>
      <HoverCardTrigger asChild>
        <Button variant="link">Review branch</Button>
      </HoverCardTrigger>
      <HoverCardContent>
        <p className="text-sm">Last updated on December 29.</p>
      </HoverCardContent>
    </HoverCard>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.hover(canvas.getByRole('button', { name: 'Review branch' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByText('Last updated on December 29.')).toBeVisible())
  }
}

export const TooltipKeyboard: Story = {
  render: () => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost">Sync</Button>
      </TooltipTrigger>
      <TooltipContent sideOffset={4}>Sync workspace metadata</TooltipContent>
    </Tooltip>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.tab()
    const trigger = canvas.getByRole('button', { name: 'Sync' })
    await expect(await page.findByRole('tooltip')).toHaveTextContent('Sync workspace metadata')
    await expect(trigger).toHaveAccessibleDescription('Sync workspace metadata')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(trigger).not.toHaveAccessibleDescription('Sync workspace metadata'))
    await expect(trigger).toHaveFocus()
  }
}

export const AnchoredPopover: Story = {
  render: () => (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">About this checkout</Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Checkout information" align="start">
        <p className="text-sm">Branch: feature/preview</p>
        <p className="text-sm text-muted-foreground">Local changes only</p>
        <PopoverArrow />
      </PopoverContent>
    </Popover>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'About this checkout' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        within(page.getByRole('dialog', { name: 'Checkout information' })).getByText(
          'Local changes only'
        )
      ).toBeVisible()
    )
  }
}

export const DialogOverPopover: Story = {
  render: () => (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">Workspace options</Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Workspace options" className="space-y-3">
        <p className="text-sm">This draft is only on this machine.</p>
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline">Review draft</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogTitle>Local draft</DialogTitle>
            <DialogDescription>Nothing has been shared yet.</DialogDescription>
          </DialogContent>
        </Dialog>
        <PopoverArrow />
      </PopoverContent>
    </Popover>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('button', { name: 'Workspace options' })
    await userEvent.click(trigger)
    const popover = await waitFor(async () => {
      const options = page.getByRole('dialog', { name: 'Workspace options' })
      await expect(options).toBeVisible()
      return options
    })
    const review = within(popover).getByRole('button', { name: 'Review draft' })
    await userEvent.click(review)
    const dialog = await waitFor(async () => {
      const draft = page.getByRole('dialog', { name: 'Local draft' })
      await expect(draft).toBeVisible()
      return draft
    })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() => expect(review).toHaveFocus())
    await waitFor(() =>
      expect(page.getByRole('dialog', { name: 'Workspace options' })).toBeVisible()
    )
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(popover).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
  }
}
