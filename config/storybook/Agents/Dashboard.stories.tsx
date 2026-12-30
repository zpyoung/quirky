import { useCallback } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { AgentDashboardDrawer } from '@/components/dashboard/AgentDashboardDrawer'
import { DashboardPopoutRoot } from '@/components/dashboard-popout/DashboardPopoutRoot'
import AgentDashboardSidebarEntry from '@/components/sidebar/AgentDashboardSidebarEntry'
import type { DashboardSnapshot } from '../../../src/shared/dashboard-snapshot'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  dashboardSnapshot,
  installDashboardDrawer,
  installStoryApi,
  ScopedStory
} from './dashboard-data'

function subscription(): () => void {
  return () => {}
}

function Popout({
  environment,
  showIdle = false,
  offline = false
}: {
  environment: StoryEnvironment
  showIdle?: boolean
  offline?: boolean
}) {
  const { connection, content, data } = environment
  const install = useCallback(() => {
    const snapshot = dashboardSnapshot({ connection, content, data }, showIdle)
    let receive: ((incoming: DashboardSnapshot) => void) | undefined
    return installStoryApi({
      dashboard: {
        onSnapshot: (listener) => {
          receive = listener
          return () => {
            receive = undefined
          }
        },
        requestSnapshot: async () => {
          queueMicrotask(() => receive?.(snapshot))
        },
        ackAgent: async () => {},
        revealAgent: async () => {},
        spawnAgent: async () => {}
      },
      agentStatus: { onSet: subscription, onClear: subscription },
      ui: {
        onAppMenuPaste: subscription,
        onEditableContextPaste: subscription,
        onAppMenuSelectionAction: subscription,
        readClipboardText: async () => '',
        writeTerminalClipboardText: async () => {}
      },
      shell: { openUrl: async () => {} },
      terminalPreview: {
        connect: async () => ({
          snapshot: offline
            ? null
            : {
                cols: 72,
                rows: 12,
                data: 'Invoice migration\r\nWaiting for a decision on legacy invoice IDs.\r\n'
              },
          replay: []
        }),
        onData: subscription,
        fit: async () => null,
        input: async () => true,
        ack: async () => {},
        unsubscribe: async () => {}
      }
    })
  }, [connection, content, data, offline, showIdle])
  const key = `${connection}:${data}:${content}:${showIdle}:${offline}`
  return (
    <ScopedStory key={key} install={install}>
      <DashboardPopoutRoot />
    </ScopedStory>
  )
}

function installDrawer() {
  const restoreApi = installStoryApi({ dashboard: { openPopout: async () => {} } })
  const restoreStore = installDashboardDrawer()
  return () => {
    restoreStore()
    restoreApi()
  }
}

function DrawerSurface() {
  return (
    <ScopedStory install={installDrawer}>
      <div className="w-56 p-2">
        <AgentDashboardSidebarEntry />
      </div>
      <AgentDashboardDrawer statusBarVisible />
    </ScopedStory>
  )
}

const meta = {
  title: 'Agents/Dashboard',
  component: DashboardPopoutRoot,
  render: (_, { globals }) => <Popout environment={storyEnvironment(globals)} />
} satisfies Meta<typeof DashboardPopoutRoot>

export default meta
type Story = StoryObj<typeof meta>

export const PopoutBoard: Story = {
  async play({ canvas }) {
    const working = await canvas.findByRole('region', { name: 'Working' })
    await expect(await within(working).findByText('checkout-speed')).toBeVisible()
    await expect(await canvas.findByText('audit-export')).toBeVisible()
    await expect(canvas.queryByRole('region', { name: 'Idle' })).not.toBeInTheDocument()
  }
}

export const InWindowDrawer: Story = {
  render: () => <DrawerSurface />,
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const drawer = await page.findByRole('dialog', { name: 'Agents' })
    const board = within(drawer)
    await waitFor(() => expect(board.getByRole('region', { name: 'Working' })).toBeVisible())
    await expect(await board.findByText('Keep the old invoice IDs after migration?')).toBeVisible()
    await userEvent.click(board.getByRole('button', { name: 'Agent Dashboard settings' }))
    const settings = await page.findByRole('menu', { name: 'Agent Dashboard settings' })
    const idleSwitch = within(settings).getByRole('switch', { name: 'Show idle agents' })
    await waitFor(() => expect(idleSwitch).toBeVisible())
    await userEvent.click(idleSwitch)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(settings).not.toBeInTheDocument())
    const idle = within(await board.findByRole('region', { name: 'Idle' }))
    const idleCard = idle.getByRole('button', {
      name: /^docs-refresh .*Review the upgrade guide\.$/
    })
    await expect(within(idleCard).getByText('docs-refresh')).toBeVisible()
    await userEvent.click(board.getByRole('button', { name: 'Close dashboard' }))
    await waitFor(() => expect(drawer).not.toBeInTheDocument())
    await userEvent.click(canvas.getByRole('button', { name: /^Agent Dashboard\b/ }))
    await waitFor(() => expect(page.getByRole('dialog', { name: 'Agents' })).toBeVisible())
  }
}

export const FiltersAndSearch: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    await canvas.findByText('checkout-speed')
    await userEvent.click(canvas.getByRole('button', { name: 'Filter' }))
    const projectMenu = await page.findByRole('menu')
    await waitFor(() => expect(projectMenu).toBeVisible())
    await userEvent.click(within(projectMenu).getByRole('menuitemcheckbox', { name: 'Orchard 2' }))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(projectMenu).not.toBeInTheDocument())
    await expect(canvas.getByText('2 of 3 shown')).toBeVisible()
    await expect(canvas.queryByText('checkout-speed')).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Remove Orchard filter' }))
    await expect(canvas.getByText('checkout-speed')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Filter' }))
    const reviewMenu = await page.findByRole('menu')
    await waitFor(() => expect(reviewMenu).toBeVisible())
    await userEvent.click(
      within(reviewMenu).getByRole('menuitemcheckbox', { name: 'Ready for review 2' })
    )
    await userEvent.click(within(reviewMenu).getByRole('menuitemcheckbox', { name: 'Draft 1' }))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(reviewMenu).not.toBeInTheDocument())
    await expect(canvas.getByText('1 of 3 shown')).toBeVisible()
    await expect(canvas.getByText('invoice-migration')).toBeVisible()
    await expect(canvas.queryByText('audit-export')).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear' }))
    await userEvent.keyboard(
      navigator.userAgent.includes('Mac') ? '{Meta>}k{/Meta}' : '{Control>}k{/Control}'
    )
    const search = canvas.getByRole('textbox', { name: 'Search agents' })
    await expect(search).toHaveFocus()
    await userEvent.type(search, 'audit-export')
    await expect(canvas.getByText('1 of 3 shown')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(search).toHaveValue('')
    await expect(canvas.getByText('checkout-speed')).toBeVisible()
  }
}

export const SubagentDetail: Story = {
  async play({ canvas, userEvent }) {
    const disclosure = await canvas.findByRole('button', { name: '1 subagent' })
    await userEvent.click(disclosure)
    await expect(canvas.getByText('Index profiler')).toBeVisible()
    await userEvent.click(disclosure)
    await expect(canvas.queryByText('Index profiler')).not.toBeInTheDocument()
  }
}

export const NeedsYou: Story = {
  async play({ canvas }) {
    const lane = within(await canvas.findByRole('region', { name: 'Needs You' }))
    await expect(await lane.findByText('Keep the old invoice IDs after migration?')).toBeVisible()
    await expect(lane.getByRole('img', { name: 'Draft review #42' })).toBeVisible()
  }
}

export const IdleVisible: Story = {
  render: (_, { globals }) => <Popout environment={storyEnvironment(globals)} showIdle />,
  async play({ canvas }) {
    const lane = within(await canvas.findByRole('region', { name: 'Idle' }))
    await expect(await lane.findByText('docs-refresh')).toBeVisible()
  }
}

export const Empty: Story = {
  render: (_, { globals }) => (
    <Popout environment={{ ...storyEnvironment(globals), data: 'empty' }} />
  ),
  async play({ canvas }) {
    await expect(
      within(await canvas.findByRole('region', { name: 'Needs You' })).getByText('None')
    ).toBeVisible()
  }
}

export const TerminalDetail: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: /invoice-migration/ }))
    const page = within(canvasElement.ownerDocument.body)
    const terminalDialog = () => page.getByRole('dialog', { name: 'invoice-migration' })
    await waitFor(() =>
      expect(within(terminalDialog()).getByRole('button', { name: 'Open worktree' })).toBeVisible()
    )
    const dialog = terminalDialog()
    await waitFor(() =>
      expect(dialog.querySelector('.xterm-rows')).toHaveTextContent(
        'Waiting for a decision on legacy invoice IDs.'
      )
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const TerminalUnavailable: Story = {
  render: (_, { globals }) => <Popout offline environment={storyEnvironment(globals)} />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: /invoice-migration/ }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        within(page.getByRole('dialog', { name: 'invoice-migration' })).getByText(
          "No live terminal — this agent's pane has closed."
        )
      ).toBeVisible()
    )
  }
}
