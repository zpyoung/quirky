import { useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import OnboardingFlow from '@/components/onboarding/OnboardingFlow'
import { GitHubRow } from '@/components/onboarding/IntegrationsStep'
import { OnboardingSkipConfirmationDialog } from '@/components/onboarding/OnboardingSkipConfirmationDialog'
import { STEPS, type StepId } from '@/components/onboarding/use-onboarding-flow-types'
import { useAppStore } from '@/store'
import { getDefaultOnboardingState } from '../../../src/shared/onboarding-defaults'
import type {
  GlobalSettings,
  GhosttyImportPreview
} from '../../../src/shared/global-settings-types'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import { applyAgentPermissionMode } from '../../../src/shared/tui-agent-permissions'
import { storyEnvironment } from '../environment'
import {
  githubStatus,
  macUserAgent,
  notificationBridge,
  setupSettings,
  setupShell,
  updateSetupSettings,
  useSetupSession
} from './setup-data'

type Args = {
  step: StepId
  agents: 'detected' | 'empty' | 'detecting' | 'missing'
  github: 'missing' | 'sign-in' | 'connected' | 'checking'
  surface: 'flow' | 'github' | 'confirmation'
  ghostty: 'absent' | 'found' | 'checking'
  notifications: Parameters<typeof notificationBridge>[0]
  manual: boolean
}

function OnboardingExample({ args, theme }: { args: Args; theme: GlobalSettings['theme'] }) {
  const [onboarding, setOnboarding] = useState(() => ({
    ...getDefaultOnboardingState(),
    lastCompletedStep: STEPS.findIndex(({ id }) => id === args.step)
  }))
  const persisted = useRef(onboarding)
  const [confirmationOpen, setConfirmationOpen] = useState(true)
  const ready = useSetupSession(() => {
    const settings = setupSettings(theme)
    const agents: TuiAgent[] = args.agents === 'detected' ? ['claude', 'codex'] : []
    return {
      prepare: () => {
        const restoreMac = macUserAgent()
        const root = document.documentElement
        const classes = ['dark', 'light'].map((token): [string, boolean] => [
          token,
          root.classList.contains(token)
        ])
        return () => {
          restoreMac()
          for (const [token, present] of classes) {
            root.classList.toggle(token, present)
          }
        }
      },
      store: {
        settings: {
          ...settings,
          defaultTuiAgent: args.agents === 'missing' ? 'claude' : 'blank',
          ...applyAgentPermissionMode({
            mode: args.manual ? 'manual' : 'yolo',
            agentDefaultArgs: settings.agentDefaultArgs,
            agentDefaultEnv: settings.agentDefaultEnv
          }),
          notifications: { ...settings.notifications, enabled: true }
        },
        detectedAgentIds: agents,
        isDetectingAgents: args.agents === 'detecting',
        refreshDetectedAgents: () =>
          args.agents === 'detecting' ? new Promise(() => {}) : Promise.resolve(agents),
        preflightStatus:
          args.github === 'checking'
            ? null
            : githubStatus(args.github !== 'missing', args.github === 'connected'),
        preflightStatusChecked: args.github !== 'checking',
        preflightStatusLoading: args.github === 'checking',
        refreshPreflightStatus: async (options) => {
          if (options?.force) {
            useAppStore.setState({
              preflightStatus: githubStatus(true, true),
              preflightStatusLoading: false
            })
          }
        },
        updateSettings: updateSetupSettings,
        recordFeatureInteraction: async () => {},
        openModal: () => {},
        createTab: (worktreeId) => ({
          id: 'setup-sign-in',
          ptyId: null,
          worktreeId,
          title: 'GitHub setup',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }),
        closeTab: () => {},
        setActiveTabForWorktree: () => {},
        setTabCustomTitle: () => {}
      },
      api: {
        app: { getFloatingTerminalCwd: () => new Promise(() => {}) },
        runtime: {
          getStatus: async () => ({
            runtimeId: 'setup-story',
            rendererGraphEpoch: 0,
            graphStatus: 'unavailable',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            capabilities: []
          })
        },
        shell: setupShell,
        notifications: notificationBridge(args.notifications),
        settings: {
          previewGhosttyImport: () => {
            if (args.ghostty === 'checking') {
              return new Promise(() => {})
            }
            const preview: GhosttyImportPreview =
              args.ghostty === 'found'
                ? {
                    found: true,
                    configPath: '/Users/story/.config/ghostty/config',
                    diff: { theme: 'light' },
                    unsupportedKeys: []
                  }
                : { found: false, diff: {}, unsupportedKeys: [] }
            return Promise.resolve(preview)
          }
        },
        onboarding: {
          update: async ({ checklist, ...update }) => {
            persisted.current = {
              ...persisted.current,
              ...update,
              checklist: { ...persisted.current.checklist, ...checklist }
            }
            return persisted.current
          }
        }
      }
    }
  })

  if (!ready) {
    return null
  }
  if (args.surface === 'github') {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <GitHubRow />
      </div>
    )
  }
  if (args.surface === 'confirmation') {
    return (
      <OnboardingSkipConfirmationDialog
        open={confirmationOpen}
        onOpenChange={setConfirmationOpen}
        onSkip={() => setConfirmationOpen(false)}
      />
    )
  }
  return onboarding.closedAt === null ? (
    <OnboardingFlow onboarding={onboarding} onOnboardingChange={setOnboarding} />
  ) : null
}

const meta: Meta<Args> = {
  title: 'Setup/Onboarding',
  args: {
    step: 'agent',
    agents: 'detected',
    github: 'missing',
    surface: 'flow',
    ghostty: 'absent',
    notifications: 'delivered',
    manual: false
  },
  render: (args, { globals, id }) => {
    const { theme } = storyEnvironment(globals)
    return (
      <OnboardingExample key={`${id}:${theme}:${JSON.stringify(args)}`} args={args} theme={theme} />
    )
  }
}
export default meta
type Story = StoryObj<Args>

export const DefaultAgent: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Pick your default agent' })
    ).toBeVisible()
    const codex = canvas.getByRole('button', { name: 'Codex' })
    await userEvent.click(codex)
    await expect(codex).toHaveAttribute('aria-pressed', 'true')
    const yolo = canvas.getByRole('switch', { name: /Yolo mode/ })
    await expect(yolo).toBeChecked()
    await userEvent.click(yolo)
    await expect(yolo).not.toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: /^Continue/ }))
    await expect(
      await canvas.findByRole('heading', { name: 'Make it feel like home' })
    ).toBeVisible()
  }
}

export const ManualAgentPermissions: Story = {
  args: { manual: true },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('switch', { name: /Yolo mode/ })).not.toBeChecked()
  }
}

export const NoDetectedAgents: Story = {
  args: { agents: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/No agents detected on your PATH/)).toBeVisible()
  }
}

export const DetectingAgents: Story = {
  args: { agents: 'detecting' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Popular agents')).toBeVisible()
    await expect(canvas.queryByText(/No agents detected on your PATH/)).not.toBeInTheDocument()
  }
}

export const AgentNotOnPath: Story = {
  args: { agents: 'missing' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Install instructions' })).toBeVisible()
  }
}

export const Appearance: Story = {
  args: { step: 'theme' },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Make it feel like home' })
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /Light.*Bright/i }))
    await waitFor(() => expect(document.documentElement).toHaveClass('light'))
    await userEvent.click(canvas.getByRole('button', { name: /Dark.*Easy/i }))
    await waitFor(() => expect(document.documentElement).toHaveClass('dark'))
  }
}

export const GhosttyDiscovered: Story = {
  args: { step: 'theme', ghostty: 'found' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText('Ghostty config detected.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Import' }))
    await expect(await canvas.findByText('Imported from Ghostty.')).toBeVisible()
  }
}

export const GhosttySearching: Story = {
  args: { step: 'theme', ghostty: 'checking' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Looking for a Ghostty config…')).toBeVisible()
  }
}

export const GitHubCliMissing: Story = {
  args: { step: 'integrations' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Set up GitHub tasks' })).toBeVisible()
    await expect(canvas.getByText('CLI not installed')).toBeVisible()
  }
}

export const GitHubSignInNeeded: Story = {
  args: { surface: 'github', github: 'sign-in' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText('Sign in needed')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Sign in' })).toBeEnabled()
    await userEvent.click(canvas.getByRole('button', { name: 'Re-check' }))
    await expect(await canvas.findByText('Connected')).toBeVisible()
  }
}

export const GitHubSignInStarting: Story = {
  args: { surface: 'github', github: 'sign-in' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Sign in' }))
    await expect(await canvas.findByRole('button', { name: 'Signing in' })).toBeDisabled()
    await waitFor(() => expect(canvas.getByText('Starting terminal...')).toBeVisible())
  }
}

export const GitHubConnected: Story = {
  args: { surface: 'github', github: 'connected' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Connected')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Re-check' })).not.toBeInTheDocument()
  }
}

export const GitHubChecking: Story = {
  args: { surface: 'github', github: 'checking' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Checking…')).toBeVisible()
  }
}

export const GitHubStepSkipped: Story = {
  args: { step: 'integrations', github: 'connected' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Set up notifications' })).toBeVisible()
    await expect(
      canvas.queryByRole('button', { name: /Go to onboarding step.*Integrations/ })
    ).not.toBeInTheDocument()
  }
}

export const Notifications: Story = {
  args: { step: 'notifications' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Set up notifications' })).toBeVisible()
    await expect(await canvas.findByText('Notifications are enabled')).toBeVisible()
  }
}

export const NotificationPermissionPending: Story = {
  args: { step: 'notifications', notifications: 'awaiting-decision' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Allow notifications for Quirky')).toBeVisible()
  }
}

export const NotificationPermissionChecking: Story = {
  args: { step: 'notifications', notifications: 'checking' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Checking notification permission…')).toBeVisible()
  }
}

export const NotificationPermissionBlocked: Story = {
  args: { step: 'notifications', notifications: 'blocked' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'macOS is not delivering Quirky notifications'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Send test notification' }))
    await expect(await canvas.findByText('Notifications are enabled')).toBeVisible()
  }
}

export const SkipConfirmation: Story = {
  args: { surface: 'confirmation' },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await waitFor(async () => {
      const candidate = body.getByRole('dialog', { name: 'Skip onboarding?' })
      await expect(candidate).toBeVisible()
      return candidate
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'No, keep going' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const SkipWithEscape: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    await expect(
      await canvas.findByRole('heading', { name: 'Pick your default agent' })
    ).toBeVisible()
    await userEvent.keyboard('{Escape}')
    const dialog = await waitFor(async () => {
      const candidate = body.getByRole('dialog', { name: 'Skip onboarding?' })
      await expect(candidate).toBeVisible()
      return candidate
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Skip' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() =>
      expect(
        canvas.queryByRole('heading', { name: 'Pick your default agent' })
      ).not.toBeInTheDocument()
    )
  }
}
