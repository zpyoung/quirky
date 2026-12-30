import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { AdvancedPane } from '@/components/settings/AdvancedPane'
import { DevToolsPane } from '@/components/settings/DevToolsPane'
import { ExperimentalPane } from '@/components/settings/ExperimentalPane'
import type { QuirkyUninstallPlan } from '../../../src/shared/uninstall/quirky-uninstall-types'
import { environmentDefaults, storyEnvironment, type StoryEnvironment } from '../environment'
import { updateSetupSettings } from '../Setup/setup-data'
import { HostSettings, useHostSettings } from './host-data'

function Pane({
  section,
  unlocked
}: {
  section: 'advanced' | 'experimental' | 'dev'
  unlocked: boolean
}) {
  const settings = useHostSettings()
  switch (section) {
    case 'dev':
      return <DevToolsPane />
    case 'experimental':
      return (
        <ExperimentalPane
          settings={settings}
          updateSettings={updateSetupSettings}
          hiddenExperimentalUnlocked={unlocked}
        />
      )
    case 'advanced':
      return <AdvancedPane settings={settings} updateSettings={updateSetupSettings} />
  }
}

function Advanced({
  environment,
  section = 'advanced',
  unlocked = false,
  uninstall = 'empty'
}: {
  environment: StoryEnvironment
  section?: 'advanced' | 'experimental' | 'dev'
  unlocked?: boolean
  uninstall?: 'empty' | 'loading' | 'unavailable' | 'installed' | 'removing'
}) {
  return (
    <HostSettings
      key={`${section}:${unlocked}:${uninstall}:${environment.theme}`}
      environment={environment}
      session={() => {
        const plan: QuirkyUninstallPlan = {
          installKind: 'mac-app',
          agents: [],
          hosts: [],
          backgroundService: null,
          hookScripts: null,
          cliCommand:
            uninstall === 'installed' || uninstall === 'removing'
              ? {
                  location: '/usr/local/bin/quirky',
                  commandName: 'quirky',
                  state: 'present',
                  detail: null
                }
              : null,
          otherQuirkyBuildName: null,
          appPath: null
        }
        return {
          api: {
            app: { relaunch: () => new Promise(() => {}) },
            quirkyUninstall: {
              getPlan: async () => {
                if (uninstall === 'loading') {
                  return new Promise(() => {})
                }
                if (uninstall === 'unavailable') {
                  throw new Error('Fixture uninstall inventory unavailable')
                }
                return plan
              },
              runStep: async ({ step }) => {
                if (uninstall === 'removing') {
                  return new Promise(() => {})
                }
                if (step === 'cli-command' && plan.cliCommand) {
                  plan.cliCommand = { ...plan.cliCommand, state: 'removed' }
                }
                return { ...plan }
              },
              finish: async () => {}
            }
          }
        }
      }}
    >
      <Pane section={section} unlocked={unlocked} />
    </HostSettings>
  )
}

const meta = {
  title: 'Settings/Advanced',
  component: Advanced,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <Advanced {...args} environment={storyEnvironment(globals)} />
} satisfies Meta<typeof Advanced>
export default meta
type Story = StoryObj<typeof meta>

export const CompatibilityRestartRequired: Story = {
  play: async ({ canvas, userEvent }) => {
    const toggle = canvas.getByRole('switch', { name: 'HTTP/1.1 Compatibility' })
    toggle.focus()
    await userEvent.keyboard(' ')
    await expect(canvas.getByText('Restart required')).toBeVisible()
    await userEvent.keyboard(' ')
    await expect(canvas.queryByText('Restart required')).not.toBeInTheDocument()
    await userEvent.click(toggle)
    await expect(canvas.getByRole('button', { name: 'Restart' })).toBeEnabled()
  }
}

export const RestartInProgress: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('switch', { name: 'HTTP/1.1 Compatibility' }))
    const restart = canvas.getByRole('button', { name: 'Restart' })
    await userEvent.click(restart)
    await expect(restart).toBeDisabled()
  }
}

export const ProxyValidation: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Configure proxy' }))
    const proxy = canvas.getByLabelText('HTTP Proxy')
    await userEvent.type(proxy, 'not-a-url{Enter}')
    await expect(proxy).toHaveAttribute('aria-invalid', 'true')
    await expect(canvas.getByText('Enter a valid proxy URL.')).toBeVisible()
    await userEvent.clear(proxy)
    await userEvent.type(proxy, 'http://proxy.example.invalid:8080{Enter}')
    await expect(proxy).not.toHaveAttribute('aria-invalid')
    await expect(proxy).toHaveValue('http://proxy.example.invalid:8080')
  }
}

export const UninstallInventory: Story = {
  args: { uninstall: 'installed' },
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole('button', { name: /Uninstall Quirky.*quirky CLI/i })
    await userEvent.click(toggle)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  }
}

export const UninstallInProgress: Story = {
  args: { uninstall: 'removing' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: /Uninstall Quirky.*quirky CLI/i })
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Uninstall' }))
    await expect(canvas.getByRole('button', { name: 'Uninstalling…' })).toBeDisabled()
  }
}

export const UninstallComplete: Story = {
  args: { uninstall: 'installed' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: /Uninstall Quirky.*quirky CLI/i })
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Uninstall' }))
    await expect(await canvas.findByText('Removed. Delete the app to finish.')).toBeVisible()
  }
}

export const NothingToUninstall: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Nothing outside the app to remove.')).toBeVisible()
  }
}

export const LoadingUninstallInventory: Story = {
  args: { uninstall: 'loading' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Checking what Quirky installed…')).toBeVisible()
  }
}

export const UninstallInventoryUnavailable: Story = {
  args: { uninstall: 'unavailable' },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('button', { name: /Uninstall Quirky.*could not check/i })
    ).toBeVisible()
  }
}

export const ExperimentalFeatures: Story = {
  args: { section: 'experimental' },
  play: async ({ canvas, userEvent }) => {
    const pet = canvas.getByRole('switch', { name: 'Pet' })
    const initial = pet.getAttribute('aria-checked')
    await userEvent.click(pet)
    await expect(pet).not.toHaveAttribute('aria-checked', initial)
    await userEvent.click(pet)
    await expect(pet).toHaveAttribute('aria-checked', initial)
  }
}

export const AgentSleepSettings: Story = {
  args: { section: 'experimental' },
  play: async ({ canvas, userEvent }) => {
    const sleep = canvas.getByRole('switch', { name: 'Toggle agent sleep' })
    if (sleep.getAttribute('aria-checked') === 'false') {
      await userEvent.click(sleep)
    }
    await expect(canvas.getByRole('spinbutton', { name: 'Sleep after' })).toBeVisible()
  }
}

export const HiddenExperimentalSettings: Story = {
  args: { section: 'experimental', unlocked: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('switch', { name: 'Terminal render diagnostics' })).toBeVisible()
  }
}

export const DevTools: Story = {
  args: { section: 'dev' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Success toast/ }))
    await waitFor(() => expect(canvas.getByText('Settings saved')).toBeVisible())
  }
}

export const DevToolsToastWithActions: Story = {
  args: { section: 'dev' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Native action toast/ }))
    await waitFor(() => expect(canvas.getByText('Native action layout check')).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: 'Primary action' }))
    await waitFor(() => expect(canvas.getByText('Primary action clicked')).toBeVisible())
  }
}

export const DevToolsFailureToast: Story = {
  args: { section: 'dev' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Error toast/ }))
    await waitFor(() => expect(canvas.getByText('Failed to sync workspace metadata')).toBeVisible())
  }
}
