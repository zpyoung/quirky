import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import WorktreeJumpPalette from '@/components/WorktreeJumpPalette'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { jumpFixture, usePaletteFixture } from './palette-data'

function CommandsPreview({ environment }: { environment: StoryEnvironment }) {
  const target = useAppStore((state) => state.settingsNavigationTarget)
  const ready = usePaletteFixture(() => {
    const fixture = jumpFixture('commands', environment)
    return {
      ...fixture,
      state: {
        ...fixture.state,
        activeModal: 'worktree-palette',
        settingsNavigationTarget: null,
        settingsSearchInputQuery: '',
        settingsSearchQuery: '',
        previousViewBeforeSettings: 'terminal'
      }
    }
  })
  if (!ready) {
    return null
  }
  return (
    <>
      <Button
        variant="outline"
        onClick={() => useAppStore.getState().openModal('worktree-palette')}
      >
        Jump to…
      </Button>
      {target?.intent === 'add-quick-command' ? (
        <output className="ml-3 text-sm">Opened Quick Commands settings</output>
      ) : null}
      <WorktreeJumpPalette />
    </>
  )
}

const meta: Meta = {
  title: 'Shell/Commands',
  render: (_args, { globals }) => {
    const environment = storyEnvironment(globals)
    return <CommandsPreview key={JSON.stringify(environment)} environment={environment} />
  }
}
export default meta
type Story = StoryObj<typeof meta>

type Play = NonNullable<Story['play']>

const searchQuickActions: Play = async ({ canvasElement, userEvent }) => {
  const page = within(canvasElement.ownerDocument.body)
  const dialog = within(await page.findByRole('dialog', { name: 'Jump to...' }))
  await userEvent.type(dialog.getByRole('combobox'), 'add quick command')
  await expect(await dialog.findByText('Actions & Settings')).toBeVisible()
  await expect(dialog.getByRole('option', { name: /Add Quick Command/ })).toBeVisible()
}

export const QuickActions: Story = { play: searchQuickActions }

export const RunQuickAction: Story = {
  play: async (context) => {
    await searchQuickActions(context)
    const page = within(context.canvasElement.ownerDocument.body)
    await context.userEvent.keyboard('{Enter}')
    await expect(await page.findByText('Opened Quick Commands settings')).toBeVisible()
  }
}

const searchEmoji: Play = async ({ canvasElement, userEvent }) => {
  const page = within(canvasElement.ownerDocument.body)
  const dialog = within(await page.findByRole('dialog', { name: 'Jump to...' }))
  await userEvent.type(dialog.getByRole('combobox'), ':rocket')
  await expect(await dialog.findByText(':rocket:')).toBeVisible()
}

export const EmojiShortcodes: Story = { play: searchEmoji }

export const AcceptEmoji: Story = {
  play: async (context) => {
    await searchEmoji(context)
    const { canvasElement, userEvent } = context
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Jump to...' })
    const dialog = within(modal)
    const input = dialog.getByRole('combobox')
    await userEvent.keyboard('{Enter}')
    await expect(input).toHaveValue('🚀 ')
    await expect(dialog.queryByText(':rocket:')).not.toBeInTheDocument()
    await expect(modal).toBeVisible()
  }
}
