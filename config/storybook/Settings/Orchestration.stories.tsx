import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { OrchestrationPane } from '@/components/settings/OrchestrationPane'
import { ORCHESTRATION_SKILL_NAME } from '@/lib/agent-feature-install-commands'
import {
  fixtureTime,
  installAiFixture,
  localHost,
  skillBridges,
  skillResult,
  unresolved,
  useAiFixture,
  useAiSettings
} from './ai-data'

type Setup = 'installed' | 'missing' | 'checking' | 'failed'

function Orchestration({ setup }: { setup: Setup }) {
  const props = useAiSettings()
  const ready = useAiFixture(() => {
    let failedOnce = false
    return installAiFixture(
      {
        settings: props.settings,
        settingsSearchQuery: '',
        recordFeatureInteraction: async () => {}
      },
      {
        'skills.discover': () => {
          if (setup === 'checking') {
            return unresolved()
          }
          if (setup === 'failed' && !failedOnce) {
            failedOnce = true
            throw new Error('Could not read the fixture skill directory')
          }
          return skillResult(setup === 'installed' ? ORCHESTRATION_SKILL_NAME : undefined)
        }
      },
      {
        ...skillBridges,
        skills: {
          freshnessInventory: async () => ({
            schemaVersion: 1,
            installations: [],
            eligibleUpdateNames: [],
            scanIssues: [],
            scannedAt: fixtureTime
          })
        }
      }
    )
  })
  return ready ? <OrchestrationPane {...props} hostScope={localHost} /> : null
}

const meta = {
  title: 'Settings/Orchestration',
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

export const InstalledSkill: Story = {
  render: () => <Orchestration setup="installed" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByRole('button', { name: 'Update' })).toBeVisible()
    const approvals = canvas.getByRole('switch', {
      name: 'Let coordinators answer worker approvals'
    })
    await expect(approvals).not.toBeChecked()
    await userEvent.click(approvals)
    await expect(approvals).toBeChecked()
  }
}

export const SkillNotInstalled: Story = {
  render: () => <Orchestration setup="missing" />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('Not installed')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Copy install command' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(page.getByRole('dialog', { name: 'Install orchestration skill' })).toBeVisible()
    )
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const CheckingSkill: Story = {
  render: () => <Orchestration setup="checking" />,
  async play({ canvas }) {
    await expect(canvas.getByText('Checking...')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Re-check' })).toBeDisabled()
  }
}

export const DiscoveryFailed: Story = {
  render: () => <Orchestration setup="failed" />,
  async play({ canvas, userEvent }) {
    await expect(
      await canvas.findByText(/Could not read the fixture skill directory/)
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Re-check' }))
    await expect(await canvas.findByText('Not installed')).toBeVisible()
    await expect(
      canvas.queryByText(/Could not read the fixture skill directory/)
    ).not.toBeInTheDocument()
  }
}
