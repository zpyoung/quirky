import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { BrowserPane } from '@/components/settings/BrowserPane'
import { BROWSER_USE_ENABLED_STORAGE_KEY } from '@/lib/browser-use-setup-state'
import { useAppStore } from '@/store'
import type { BrowserSessionProfile } from '../../../src/shared/browser-workspace-types'
import type { BrowserIdentityModeStatus } from '../../../src/shared/browser-user-agent-mode'
import type { BrowserSitePermissionEntry } from '../../../src/shared/browser-site-permission'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  idle,
  pending,
  runtimeFixture,
  updateWorkflowSettings,
  useWorkflowSettings
} from './workflow-data'

const meta = {
  title: 'Settings/Browser',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-3xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>
type BrowserState =
  | 'default'
  | 'profiles'
  | 'permissions'
  | 'extensions-offline'
  | 'identity-reset'
  | 'identity-loading'
  | 'agent-setup'

function BrowserWorkflow({
  state,
  environment
}: {
  state: BrowserState
  environment: StoryEnvironment
}) {
  const settings = useWorkflowSettings(() => {
    const origin = 'https://meet.example.test'
    let entries: BrowserSitePermissionEntry[] =
      state === 'permissions' ? [{ origin, decisions: { camera: 'block' } }] : []
    const profiles: BrowserSessionProfile[] = [
      {
        id: 'default',
        scope: 'default',
        partition: 'persist:fixture-default',
        label: 'Default',
        source: null
      },
      ...(state === 'profiles'
        ? [
            {
              id: 'research',
              scope: 'isolated' as const,
              partition: 'persist:fixture-research',
              label: 'Research Lab',
              source: null
            }
          ]
        : [])
    ]
    let identity: BrowserIdentityModeStatus = {
      identity:
        state === 'identity-reset'
          ? {
              state: 'corrupt',
              appliedMode: 'native',
              configuredMode: null,
              explicitSelection: null,
              migrationNoticePending: null,
              restartRequired: false
            }
          : {
              state: 'valid',
              appliedMode: 'native',
              configuredMode: 'native',
              explicitSelection: true,
              migrationNoticePending: false,
              restartRequired: false
            },
      migrationNotice: null
    }
    return {
      environment,
      prepare: () => {
        const previous = localStorage.getItem(BROWSER_USE_ENABLED_STORAGE_KEY)
        localStorage.setItem(BROWSER_USE_ENABLED_STORAGE_KEY, state === 'agent-setup' ? '1' : '0')
        return () => {
          if (previous === null) {
            localStorage.removeItem(BROWSER_USE_ENABLED_STORAGE_KEY)
          } else {
            localStorage.setItem(BROWSER_USE_ENABLED_STORAGE_KEY, previous)
          }
        }
      },
      store: {
        activeWorktreeId: null,
        activeRepoId: null,
        repos: [],
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map(),
        runtimeEnvironments: [],
        runtimeStatusByEnvironmentId: new Map(),
        browserDefaultUrl: 'https://docs.example.test',
        browserDefaultSearchEngine: 'google',
        browserDefaultZoomLevel: 1,
        browserSessionProfiles: [...profiles],
        browserSessionProfilesByHostId: { local: [...profiles] },
        browserSessionHostIdOverride: null,
        browserSessionImportState: null,
        detectedBrowsers: [],
        setBrowserDefaultUrl: (browserDefaultUrl) => useAppStore.setState({ browserDefaultUrl }),
        setBrowserDefaultSearchEngine: (browserDefaultSearchEngine) =>
          useAppStore.setState({ browserDefaultSearchEngine }),
        setBrowserDefaultZoomLevel: (browserDefaultZoomLevel) =>
          useAppStore.setState({ browserDefaultZoomLevel }),
        setBrowserSessionHostId: async (browserSessionHostIdOverride) =>
          useAppStore.setState({ browserSessionHostIdOverride }),
        setDefaultBrowserSessionProfileId: async (id) =>
          updateWorkflowSettings({ browserDefaultProfileIdByHostId: id ? { local: id } : {} }),
        fetchBrowserSessionProfiles: idle,
        fetchDetectedBrowsers: idle,
        recordFeatureInteraction: idle,
        createBrowserSessionProfile: async (scope, label) => {
          const id = `fixture-profile-${profiles.length}`
          const profile = { id, scope, label, partition: `persist:${id}`, source: null }
          profiles.push(profile)
          useAppStore.setState({
            browserSessionProfiles: [...profiles],
            browserSessionProfilesByHostId: { local: [...profiles] }
          })
          return profile
        }
      },
      api: {
        runtime: runtimeFixture((method) => {
          if (method === 'skills.discover') {
            return { skills: [], sources: [], scannedAt: 1 }
          }
          throw new Error(`Unexpected fixture request: ${method}`)
        }),
        browser: {
          onSessionProfilesChanged: () => () => {},
          sessionGoogleCookieClearTarget: async () => null,
          sessionClearCookies: async ({ profileId }) => profiles.some(({ id }) => id === profileId),
          sessionDetectBrowserDataSources: async () => [],
          identityGet: async () => (state === 'identity-loading' ? pending() : identity),
          identitySet: async (mode) => {
            identity = {
              identity: {
                state: 'valid',
                appliedMode: 'native',
                configuredMode: mode,
                explicitSelection: true,
                migrationNoticePending: false,
                restartRequired: mode !== 'native'
              },
              migrationNotice: null
            }
            return { ok: true, identity: identity.identity }
          },
          sitePermissionsList: async ({ profileId }) => (profileId === 'default' ? entries : []),
          sitePermissionsSet: async ({ profileId, origin: site, permission, decision }) => {
            if (profileId !== 'default' || site !== origin) {
              throw new Error('Unknown fixture profile or site')
            }
            entries = entries.flatMap((entry) => {
              const decisions = { ...entry.decisions }
              if (decision === null) {
                delete decisions[permission]
              } else {
                decisions[permission] = decision
              }
              return Object.keys(decisions).length ? [{ ...entry, decisions }] : []
            })
            return entries
          },
          extensions: async (request) =>
            request.kind === 'list' && state !== 'extensions-offline'
              ? { ok: true, entries: [] }
              : { ok: false }
        }
      }
    }
  })
  return settings ? (
    <BrowserPane settings={settings} updateSettings={updateWorkflowSettings} />
  ) : null
}

function browser(state: BrowserState): Story['render'] {
  return (_, { globals }) => (
    <BrowserWorkflow key={state} state={state} environment={storyEnvironment(globals)} />
  )
}

export const BrowserDefaults: Story = {
  render: browser('default'),
  async play({ canvas, userEvent }) {
    const home = canvas.getByPlaceholderText('https://google.com')
    await expect(home).toHaveValue('https://docs.example.test')
    await userEvent.clear(home)
    await userEvent.type(home, 'guide.example.test{Enter}')
    await expect(home).toHaveValue('https://guide.example.test/')
    await expect(
      await canvas.findByText('No sites have been allowed or blocked yet.')
    ).toBeVisible()
    await expect(await canvas.findByText('No extensions installed in this profile.')).toBeVisible()
  }
}
export const BrowserProfiles: Story = {
  render: browser('profiles'),
  async play({ canvas, canvasElement, userEvent }) {
    await expect((await canvas.findAllByText('Research Lab'))[0]).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Add Profile' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'New Browser Profile'
    })
    await userEvent.type(within(dialog).getByPlaceholderText('Profile name'), 'Design Review')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await expect((await canvas.findAllByText('Design Review'))[0]).toBeVisible()
  }
}
export const RememberedSitePermissions: Story = {
  render: browser('permissions'),
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('meet.example.test')).toBeVisible()
    const camera = canvas.getByRole('combobox', { name: 'Camera' })
    await expect(camera).toHaveTextContent('Block')
    await userEvent.click(camera)
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'Ask again' })
    )
    await expect(
      await canvas.findByText('No sites have been allowed or blocked yet.')
    ).toBeVisible()
  }
}
export const BrowserExtensionsUnavailable: Story = {
  render: browser('extensions-offline'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Could not read the installed extensions.')).toBeVisible()
  }
}
export const BrowserIdentityLoading: Story = {
  render: browser('identity-loading'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Loading…')).toBeVisible()
  }
}
export const BrowserIdentityRequiresReset: Story = {
  render: browser('identity-reset'),
  async play({ canvas }) {
    await expect(
      await canvas.findByText('Identity data must be reset explicitly before it can be changed.')
    ).toBeVisible()
  }
}
export const AgentBrowserSetup: Story = {
  render: browser('agent-setup'),
  async play({ canvas }) {
    await expect(
      await canvas.findByText(
        'Let coding agents drive this browser with your logins. Finish the steps below.'
      )
    ).toBeVisible()
  }
}
export const BrowserImportWithoutSources: Story = {
  render: browser('default'),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Import Browser Data…' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Import Browser Data'
    })
    await waitFor(() =>
      expect(
        within(dialog).getByText(
          'No browser profiles with importable data were found on this computer.'
        )
      ).toBeVisible()
    )
  }
}
