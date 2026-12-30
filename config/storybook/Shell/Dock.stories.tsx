import { use, useReducer, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { DockFrame } from '@/app-shell/app-rail/DockFrame'
import {
  DEFAULT_DOCK_LAYOUT,
  updateDockLayout,
  type DockLayout,
  type DockToolId
} from '@/app-shell/app-rail/dock-layout'
import { getBuiltinRailTools } from '@/app-shell/app-rail/rail-items'
import { scopeDockWidth, useStoryScope } from './window-data'

const splitLayout: DockLayout = {
  ...DEFAULT_DOCK_LAYOUT,
  open: {
    'left-top': 'worktrees',
    'left-bottom': 'needs-you',
    'right-top': 'files',
    'right-bottom': 'source-control',
    'bottom-left': 'agent-sessions',
    'bottom-right': 'session-info'
  },
  moved: [{ id: 'files', slot: 'right-top' }],
  sizes: { ...DEFAULT_DOCK_LAYOUT.sizes, bottomHeight: 160 }
}

const content: Partial<Record<DockToolId, string>> = {
  worktrees: 'Main checkout',
  'needs-you': 'No pending requests',
  files: 'README.md',
  'source-control': '2 changed files',
  'agent-sessions': 'Review picker',
  'session-info': 'Local session'
}

function PendingTool({ pending }: { pending: Promise<never> }) {
  use(pending)
  return null
}

function DockExample({ mode }: { mode: 'split' | 'single' | 'compact' | 'empty' | 'loading' }) {
  const ready = useStoryScope(scopeDockWidth)
  const [layout, dispatch] = useReducer(
    updateDockLayout,
    mode === 'split' || mode === 'compact'
      ? splitLayout
      : mode === 'empty'
        ? { ...DEFAULT_DOCK_LAYOUT, open: { ...DEFAULT_DOCK_LAYOUT.open, 'left-top': null } }
        : DEFAULT_DOCK_LAYOUT
  )
  const [pending] = useState(() => (mode === 'loading' ? new Promise<never>(() => {}) : null))
  if (!ready) {
    return null
  }
  return (
    <div
      className="flex h-[620px] max-w-full bg-sidebar p-1"
      style={{ width: mode === 'compact' ? 500 : 1040 }}
    >
      <DockFrame
        sizes={layout.sizes}
        open={layout.open}
        items={getBuiltinRailTools().filter(({ id }) => content[id])}
        dispatch={dispatch}
        center={<h1 className="p-3 text-sm font-semibold">Orchard workspace</h1>}
        page={null}
        pageOpen={false}
        openAsPage={() => undefined}
        renderTool={(id) =>
          pending ? (
            <PendingTool pending={pending} />
          ) : (
            <p className="p-3 text-xs text-muted-foreground">{content[id]}</p>
          )
        }
      />
    </div>
  )
}

const meta = {
  title: 'Shell/Dock',
  component: DockExample,
  args: { mode: 'split' },
  render: (args) => <DockExample key={args.mode} {...args} />
} satisfies Meta<typeof DockExample>

export default meta

type Story = StoryObj<typeof meta>

export const SplitAndResize: Story = {
  async play({ canvas, userEvent }) {
    const worktrees = await canvas.findByRole('region', { name: 'Worktrees' })
    await expect(within(worktrees).getByText('Main checkout')).toBeVisible()
    await expect(canvas.getByRole('region', { name: 'Files' })).toBeVisible()
    await expect(canvas.getByRole('region', { name: 'Source control' })).toBeVisible()
    await expect(canvas.getByRole('region', { name: 'Session info' })).toBeVisible()
    const split = canvas.getByRole('separator', { name: 'Resize left column split' })
    await expect(split).toHaveAttribute('aria-valuenow', '50')
    split.focus()
    await userEvent.keyboard('{End}')
    await expect(split).toHaveAttribute('aria-valuenow', '80')
    await userEvent.keyboard('{Home}')
    await expect(split).toHaveAttribute('aria-valuenow', '20')
    const move = within(worktrees).getByRole('button', { name: 'Move tool' })
    move.focus()
    await userEvent.keyboard('{Enter}')
    const menu = await within(move.ownerDocument.body).findByRole('menu')
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Right top' }))
    await expect(worktrees).toHaveAttribute('data-dock-slot', 'right-top')
    await expect(canvas.queryByRole('region', { name: 'Files' })).not.toBeInTheDocument()
    await expect(canvas.getByRole('heading', { name: 'Orchard workspace' })).toBeVisible()
  }
}

export const SingleTool: Story = {
  args: { mode: 'single' },
  async play({ canvas, userEvent }) {
    const worktrees = await canvas.findByRole('region', { name: 'Worktrees' })
    await expect(canvas.getByRole('separator', { name: 'Resize left column' })).toBeVisible()
    const close = within(worktrees).getByRole('button', { name: 'Close slot' })
    close.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.queryByRole('region', { name: 'Worktrees' })).not.toBeInTheDocument()
    await expect(canvas.getByRole('heading', { name: 'Orchard workspace' })).toBeVisible()
  }
}

export const EmptyDock: Story = {
  args: { mode: 'empty' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('heading', { name: 'Orchard workspace' })).toBeVisible()
    await expect(canvas.queryByRole('region')).not.toBeInTheDocument()
    await expect(canvas.queryByRole('separator')).not.toBeInTheDocument()
  }
}

export const LoadingTool: Story = {
  args: { mode: 'loading' },
  async play({ canvas }) {
    const worktrees = await canvas.findByRole('region', { name: 'Worktrees' })
    await expect(
      await within(worktrees).findByRole('status', { name: 'Loading tool' })
    ).toBeVisible()
    await expect(canvas.getByRole('heading', { name: 'Orchard workspace' })).toBeVisible()
  }
}

export const CompactFrame: Story = {
  args: { mode: 'compact' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('region', { name: 'Agent sessions' })).toBeVisible()
    await expect(canvas.getByRole('separator', { name: 'Resize bottom row split' })).toBeVisible()
    await expect(canvas.queryByRole('region', { name: 'Worktrees' })).not.toBeInTheDocument()
    await expect(
      canvas.queryByRole('separator', { name: 'Resize right column' })
    ).not.toBeInTheDocument()
  }
}
