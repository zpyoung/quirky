import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, fn, waitFor, within } from 'storybook/test'
import { UsageRosterPanel } from '@/components/status-bar/UsageRosterPanel'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits, RateLimitWindow } from '../../../src/shared/rate-limit-types'
import type { StatusBarUsageMode } from '../../../src/shared/status-bar-usage-mode'

const snapshot = {
  updatedAt: 1,
  session: null,
  weekly: null,
  error: null,
  status: 'ok'
} satisfies Omit<ProviderRateLimits, 'provider'>

const windowUsage = (usedPercent: number, windowMinutes: number): RateLimitWindow => ({
  usedPercent,
  windowMinutes,
  resetsAt: null,
  resetDescription: null
})

const quotas: ProviderRateLimits[] = [
  { ...snapshot, provider: 'codex', session: windowUsage(42, 300), weekly: windowUsage(19, 10080) },
  { ...snapshot, provider: 'claude', session: windowUsage(91, 300), weekly: windowUsage(57, 10080) }
]

function UsageFixture({
  providers,
  initialMode = 'verbose',
  refreshResult,
  onSignIn
}: {
  providers: ProviderRateLimits[]
  initialMode?: StatusBarUsageMode
  refreshResult?: ProviderRateLimits[]
  onSignIn: (id: ProviderRateLimits['provider']) => void
}) {
  const [rows, setRows] = useState(providers)
  const [mode, setMode] = useState(initialMode)
  return (
    <div className="flex h-[24rem] items-end bg-background p-5 text-foreground">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm">
            Usage
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="p-0">
          <UsageRosterPanel
            providers={rows}
            display="used"
            statusBarUsageMode={mode}
            onStatusBarUsageModeChange={setMode}
            isRefreshing={rows.some((row) => row.status === 'fetching')}
            onRefresh={() => setRows(refreshResult ?? providers)}
            onSignIn={onSignIn}
            canSignIn={(id) => id === 'codex'}
            onOpenProvider={() => undefined}
            onManageAccounts={() => undefined}
            onUsageDetails={() => undefined}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const meta = {
  title: 'Shell/Usage',
  component: UsageFixture,
  args: { providers: quotas, onSignIn: fn() }
} satisfies Meta<typeof UsageFixture>
export default meta
type Story = StoryObj<typeof meta>

export const DetailedQuotaRoster: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('button', { name: 'Usage' })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    const menu = within(await within(canvasElement.ownerDocument.body).findByRole('menu'))
    await waitFor(async () => {
      await expect(menu.getByText('91%')).toBeVisible()
      await expect(menu.getByText('57%')).toBeVisible()
    })
    const compact = menu.getByRole('radio', { name: 'Compact' })
    await userEvent.click(compact)
    await expect(compact).toBeChecked()
    await expect(menu.getByText('91%')).toBeVisible()
    await expect(menu.queryByText('57%')).not.toBeInTheDocument()
    await userEvent.click(menu.getByRole('radio', { name: 'Detailed' }))
    await expect(menu.getByText('57%')).toBeVisible()
  }
}

export const CompactQuotaRoster: Story = {
  args: { initialMode: 'compact' },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Usage' }))
    const menu = within(await within(canvasElement.ownerDocument.body).findByRole('menu'))
    await expect(menu.getByRole('radio', { name: 'Compact' })).toBeChecked()
    await waitFor(() => expect(menu.getByText('42%')).toBeVisible())
    await expect(menu.queryByText('19%')).not.toBeInTheDocument()
  }
}

export const LoadingUsage: Story = {
  args: { providers: [{ ...snapshot, provider: 'claude', status: 'fetching' }] },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Usage' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Loading usage…')).toBeVisible())
  }
}

export const NoUsageData: Story = {
  args: { providers: [{ ...snapshot, provider: 'claude' }] },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Usage' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('No usage data')).toBeVisible())
  }
}

export const SignInRequired: Story = {
  args: {
    providers: [{ ...snapshot, provider: 'codex', status: 'error', error: 'Not signed in' }],
    onSignIn: fn()
  },
  async play({ args, canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Usage' }))
    const signIn = await within(canvasElement.ownerDocument.body).findByRole('menuitem', {
      name: /Codex.*not signed in/
    })
    await waitFor(() => expect(within(signIn).getByText('Sign in')).toBeVisible())
    await userEvent.click(signIn)
    await expect(args.onSignIn).toHaveBeenCalledWith('codex')
  }
}

export const RetryProviderRefresh: Story = {
  args: {
    providers: [
      { ...snapshot, provider: 'claude', status: 'error', error: 'Connection timed out' }
    ],
    refreshResult: quotas
  },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Usage' }))
    const menu = within(await within(canvasElement.ownerDocument.body).findByRole('menu'))
    await waitFor(() => expect(menu.getByText('Refresh failed')).toBeVisible())
    await userEvent.click(menu.getByRole('menuitem', { name: 'Refresh rate limits' }))
    await waitFor(() => expect(menu.getByText('91%')).toBeVisible())
    await waitFor(() => expect(menu.queryByText('Refresh failed')).not.toBeInTheDocument())
  }
}

export const ProviderUnavailable: Story = {
  args: { providers: [{ ...snapshot, provider: 'gemini', status: 'unavailable' }] },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Usage' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Usage unavailable')).toBeVisible())
  }
}
