import type { Meta, StoryObj } from '@storybook/react-vite'
import { Toaster } from 'sonner'
import { expect, waitFor, within } from 'storybook/test'
import { cn } from '@/lib/utils'
import { storyEnvironment } from '../environment'
import { DesktopPreview, type GalleryState, type GalleryWidth } from './DesktopPreview'
import { MobilePreview } from './gallery-mobile-preview.js'
import './gallery.css'

type Args = { width: GalleryWidth }

function gallery(state: GalleryState): NonNullable<Meta<Args>['render']> {
  return ({ width }, { globals }) => {
    const { theme } = storyEnvironment(globals)

    return (
      <div data-controls-gallery className="min-h-screen bg-sidebar text-foreground">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-background px-4 py-2">
          <h1 className="text-sm font-semibold">UI gallery</h1>
          <p className="hidden text-xs text-muted-foreground lg:block">
            Contributor-only previews of production components.
          </p>
        </header>

        <main className="mx-auto flex w-full max-w-[1320px] flex-wrap items-start gap-x-4 gap-y-5 p-4">
          <section
            aria-label="Desktop preview"
            className={cn(
              'min-w-0',
              width === 'narrow'
                ? 'w-[440px] max-w-full shrink-0'
                : 'max-w-[880px] flex-[1_1_560px]'
            )}
          >
            <h2 className="mb-2 text-xs font-semibold tracking-[0.05em] text-muted-foreground uppercase">
              Desktop
            </h2>
            <DesktopPreview key={state} theme={theme} width={width} state={state} />
          </section>

          <section
            aria-label="Mobile preview"
            className={cn('max-w-full shrink-0', width === 'narrow' ? 'w-[320px]' : 'w-[360px]')}
          >
            <h2 className="mb-2 text-xs font-semibold tracking-[0.05em] text-muted-foreground uppercase">
              Phone
            </h2>
            <div
              data-preview="mobile"
              data-theme={theme}
              data-width={width}
              data-state={state}
              className="min-w-0 overflow-visible rounded-xl border border-border bg-background shadow-xs"
            >
              <MobilePreview key={state} theme={theme} width={width} state={state} />
            </div>
          </section>
        </main>

        <Toaster theme={theme} position="bottom-right" closeButton />
      </div>
    )
  }
}

const meta = {
  title: 'Controls/Gallery',
  args: { width: 'regular' },
  argTypes: {
    width: { name: 'Width', options: ['regular', 'narrow'], control: { type: 'inline-radio' } }
  }
} satisfies Meta<Args>
export default meta

type Story = StoryObj<Args>

export const Populated: Story = {
  render: gallery('populated'),
  async play({ canvas, canvasElement, userEvent }) {
    const desktop = within(canvas.getByRole('region', { name: 'Desktop preview' }))
    const phone = within(canvas.getByRole('region', { name: 'Mobile preview' }))
    const trigger = desktop.getByRole('combobox', { name: 'Choose workspace' })
    const portal = within(canvasElement.ownerDocument.body)

    trigger.focus()
    await userEvent.keyboard('{Enter}')
    const search = await portal.findByRole('combobox', { name: 'Search workspaces' })
    await waitFor(() => expect(search).toHaveFocus())
    await userEvent.type(search, 'release')
    await expect(portal.getByRole('option', { name: /Release train/ })).toBeVisible()
    await expect(portal.queryByRole('option', { name: /Project notes/ })).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(search).not.toBeInTheDocument())
    trigger.blur()

    const reduceMotion = phone.getByRole('switch', { name: 'Reduce motion' })
    await expect(reduceMotion).not.toBeChecked()
    await userEvent.click(reduceMotion)
    await expect(reduceMotion).toBeChecked()
    await userEvent.click(reduceMotion)
    await expect(reduceMotion).not.toBeChecked()
    reduceMotion.blur()
  }
}

export const Long: Story = { render: gallery('long') }
export const Empty: Story = { render: gallery('empty') }
export const Loading: Story = { render: gallery('loading') }
export const ErrorState: Story = { name: 'Error', render: gallery('error') }
export const Disconnected: Story = { render: gallery('disconnected') }
