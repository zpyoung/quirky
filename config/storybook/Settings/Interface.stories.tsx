import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { ChatSettingsSection } from '@/components/settings/ChatSettingsSection'
import { InputPane } from '@/components/settings/InputPane'
import { NotificationsPane } from '@/components/settings/NotificationsPane'
import { SettingsGroup } from '@/components/settings/SettingsGroup'
import {
  ActiveSettingsSectionProvider,
  SettingsSection
} from '@/components/settings/SettingsSection'
import {
  ColorField,
  NumberField,
  SettingsSegmentedControl
} from '@/components/settings/SettingsFormControls'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/components/settings/settings-host-scope'
import { useAppStore } from '@/store'
import { getDefaultSourceControlAiSettings } from '../../../src/shared/source-control-ai-settings'
import { interfaceSettings, useInterfaceFixture, useInterfaceSettings } from './interface-data'

function InputFixture({ enabled }: { enabled: boolean }) {
  const ready = useInterfaceFixture(() => ({ store: { settingsSearchQuery: '' } }))
  const props = useInterfaceSettings({ primarySelectionMiddleClickPaste: enabled })
  return ready ? (
    <SettingsSection
      id="input"
      title="Input & Editing"
      description="Selection and editing behavior."
      isActive
    >
      <SettingsGroup bodyClassName="py-4">
        <InputPane {...props} />
      </SettingsGroup>
    </SettingsSection>
  ) : null
}

function ChatFixture({
  desktop = true,
  matchTerminal = false
}: {
  desktop?: boolean
  matchTerminal?: boolean
}) {
  const ready = useInterfaceFixture(() => ({
    store: {
      settingsSearchQuery: '',
      settings: {
        ...interfaceSettings(),
        nativeChatAppearance: { matchTerminalInterface: matchTerminal, fontSize: 18 }
      }
    },
    api: {
      runtime: {
        getStatus: async () => ({
          runtimeId: 'storybook',
          rendererGraphEpoch: 1,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0,
          capabilities: []
        })
      }
    }
  }))
  const settings = useAppStore((state) => state.settings)
  return ready && settings ? (
    <ActiveSettingsSectionProvider value="chat">
      <ChatSettingsSection
        settings={settings}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        updateSettings={(patch) =>
          useAppStore.setState((state) => ({
            settings: { ...(state.settings ?? settings), ...patch }
          }))
        }
        writeSourceControlAiSettings={async (patch) => {
          const current = useAppStore.getState().settings ?? settings
          const sourceControlAi = current.sourceControlAi ?? getDefaultSourceControlAiSettings()
          const updates = typeof patch === 'function' ? patch(sourceControlAi) : patch
          useAppStore.setState({
            settings: { ...current, sourceControlAi: { ...sourceControlAi, ...updates } }
          })
        }}
        searchEntries={[]}
        showDesktopOnlySettings={desktop}
        isMounted
      />
    </ActiveSettingsSectionProvider>
  ) : null
}

type Permission = 'off' | 'checking' | 'awaiting-decision' | 'blocked' | 'delivered'

function NotificationsFixture({ permission }: { permission: Permission }) {
  const ready = useInterfaceFixture(() => ({
    store: { recordFeatureInteraction: async () => {}, settingsSearchQuery: '' },
    api: {
      notifications: {
        getPermissionStatus: async () => ({ platform: 'darwin', supported: true, requested: true }),
        probeDelivery: async () =>
          permission === 'checking'
            ? new Promise(() => {})
            : { state: permission === 'off' ? 'delivered' : permission, authoritative: false },
        dispatch: async () => ({ delivered: true }),
        playSound: async () => ({ played: true }),
        openSystemSettings: async () => {}
      },
      shell: { pickAudio: async () => '/home/story/chime.wav' }
    }
  }))
  const props = useInterfaceSettings({
    notifications: { ...interfaceSettings().notifications, enabled: permission !== 'off' }
  })
  return ready ? (
    <SettingsSection
      id="notifications"
      title="Notifications"
      description="Native system notifications and sounds."
      isActive
    >
      <SettingsGroup bodyClassName="py-4">
        <NotificationsPane {...props} />
      </SettingsGroup>
    </SettingsSection>
  ) : null
}

const themeOptions: {
  value: 'system' | 'dark' | 'light'
  label: string
  disabled?: boolean
  tooltip?: string
}[] = [
  { value: 'system', label: 'System' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light', disabled: true, tooltip: 'This preview only has a dark theme.' }
]

function FormFixture({ disabled }: { disabled: boolean }) {
  const [size, setSize] = useState<number | undefined>(14)
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system')
  const [color, setColor] = useState('#5a77cc')
  return (
    <SettingsGroup title="Appearance controls" bodyClassName="py-4">
      <NumberField
        label="Text size"
        value={size}
        min={12}
        max={24}
        integer
        defaultValue={14}
        suffix="px"
        onChange={setSize}
        onClear={() => setSize(undefined)}
        disabled={disabled}
        disabledReason="Set by terminal interface."
      />
      <SettingsSegmentedControl
        ariaLabel="Theme mode"
        options={themeOptions}
        value={theme}
        onChange={setTheme}
      />
      <ColorField
        label="Tint color"
        description="Color used to tint the sidebar."
        value={color}
        fallback="#5a77cc"
        onChange={setColor}
      />
    </SettingsGroup>
  )
}

const meta = {
  title: 'Settings/Interface',
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-4xl p-6">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta
type Story = StoryObj

export const Chat: Story = {
  render: () => <ChatFixture />,
  play: async ({ canvas, userEvent }) => {
    const input = await canvas.findByRole('spinbutton', { name: 'Text size' })
    await expect(input).toHaveValue(18)
    await userEvent.click(canvas.getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(input).toHaveValue(14))
  }
}

export const ChatMatchesTerminal: Story = {
  render: () => <ChatFixture desktop={false} matchTerminal />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('spinbutton', { name: 'Text size' })).toBeDisabled()
    await expect(canvas.queryByText('Name chats automatically')).not.toBeInTheDocument()
  }
}

export const InputAndEditing: Story = {
  render: () => <InputFixture enabled />,
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole('switch', { name: 'Middle-click Paste from Selection' })
    await expect(toggle).toBeChecked()
    await userEvent.tab()
    await expect(toggle).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect(toggle).not.toBeChecked()
  }
}

export const NotificationsEnabled: Story = {
  render: () => <NotificationsFixture permission="delivered" />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText('Notifications are enabled')).toBeVisible()
    const hidden = canvas.getByRole('switch', { name: 'Notify About Hidden Workspaces' })
    const checked = hidden.getAttribute('aria-checked')
    await userEvent.click(hidden)
    await expect(hidden).toHaveAttribute('aria-checked', checked === 'true' ? 'false' : 'true')
  }
}

export const NotificationsDisabled: Story = {
  render: () => <NotificationsFixture permission="off" />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('button', { name: 'Send Test Notification' })
    ).toBeDisabled()
  }
}

export const NotificationPermissionChecking: Story = {
  render: () => <NotificationsFixture permission="checking" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Checking notification permission…')).toBeVisible()
  }
}

export const NotificationPermissionPending: Story = {
  render: () => <NotificationsFixture permission="awaiting-decision" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Allow notifications for Quirky')).toBeVisible()
  }
}

export const NotificationPermissionBlocked: Story = {
  render: () => <NotificationsFixture permission="blocked" />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'macOS is not delivering Quirky notifications'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Send Test Notification' }))
    await expect(await canvas.findByText('Notifications are enabled')).toBeVisible()
  }
}

export const FormControls: Story = {
  render: () => <FormFixture disabled={false} />,
  play: async ({ canvas, userEvent, canvasElement }) => {
    const size = canvas.getByRole('spinbutton', { name: 'Text size' })
    await userEvent.clear(size)
    await userEvent.type(size, '99{Enter}')
    await expect(size).toHaveValue(24)
    const dark = canvas.getByRole('radio', { name: 'Dark' })
    await userEvent.click(dark)
    await expect(dark).toBeChecked()
    const color = canvas.getByRole('textbox')
    await userEvent.clear(color)
    await userEvent.type(color, '#345678')
    await expect(canvasElement.querySelector('input[type="color"]')).toHaveValue('#345678')
  }
}

export const DisabledControls: Story = {
  render: () => <FormFixture disabled />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole('spinbutton', { name: 'Text size' })).toBeDisabled()
    const light = canvas.getByRole('radio', { name: 'Light' })
    await expect(light).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(light)
    await expect(canvas.getByRole('radio', { name: 'System' })).toBeChecked()
  }
}
