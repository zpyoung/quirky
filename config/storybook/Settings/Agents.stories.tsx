import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { AgentsPane } from '@/components/settings/AgentsPane'
import { getAgentGeneratedTabTitlesTitle } from '@/components/settings/agent-generated-tab-title-copy'
import { useAppStore } from '@/store'
import { storyEnvironment } from '../environment'
import {
  installAiFixture,
  localHost,
  unavailableHost,
  useAiFixture,
  useAiSettings
} from './ai-data'

type Inventory = 'detected' | 'empty' | 'checking' | 'unavailable'

function Agents({ inventory }: { inventory: Inventory }) {
  const settings = useAiSettings({ tabAutoGenerateTitle: true })
  const ready = useAiFixture(() =>
    installAiFixture({
      updateSettings: settings.updateSettings,
      settings: settings.settings,
      settingsSearchQuery: '',
      runtimeEnvironments: [],
      detectedAgentIds:
        inventory === 'detected' ? ['claude'] : inventory === 'checking' ? null : [],
      isDetectingAgents: inventory === 'checking',
      ensureDetectedAgents: async () => [],
      refreshDetectedAgents: async () => {
        useAppStore.setState({ detectedAgentIds: ['claude'] })
        return ['claude']
      }
    })
  )
  return ready ? (
    <AgentsPane
      {...settings}
      hostScope={inventory === 'unavailable' ? unavailableHost : localHost}
    />
  ) : null
}

const meta = {
  title: 'Settings/Agents',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-4xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

export const DetectedAgents: Story = {
  render: (_, { globals }) => {
    const inventory = storyEnvironment(globals).data === 'empty' ? 'empty' : 'detected'
    return <Agents key={inventory} inventory={inventory} />
  },
  async play({ canvas, userEvent }) {
    const titles = canvas.getByRole('switch', { name: getAgentGeneratedTabTitlesTitle() })
    await expect(titles).toBeChecked()
    titles.focus()
    await userEvent.keyboard(' ')
    await expect(titles).not.toBeChecked()
    await userEvent.keyboard(' ')
    await expect(titles).toBeChecked()
  }
}

export const EmptyInventory: Story = {
  render: () => <Agents inventory="empty" />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(/^No agents detected/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh' }))
    await expect(await canvas.findByText(/^\d+ detected$/)).toBeVisible()
    await expect(canvas.queryByText(/^No agents detected/)).not.toBeInTheDocument()
  }
}

export const DetectingAgents: Story = {
  render: () => <Agents inventory="checking" />,
  async play({ canvas }) {
    await expect(canvas.getByText('Detecting installed agents…')).toBeVisible()
  }
}

export const HostUnavailable: Story = {
  render: () => <Agents inventory="unavailable" />,
  async play({ canvas }) {
    await expect(canvas.getByText(/^This server is no longer saved/)).toBeVisible()
  }
}
