import { expect, type FrameLocator, type Locator, type Page } from '@stablyai/playwright-test'

type Group = 'home' | 'settings' | 'diagnostics' | 'pairing' | 'attention' | 'shell'
type Text = string | RegExp
type Target = (mobile: FrameLocator) => Locator

type Scene = {
  id: string
  title: string
  group: Group
  visible: Target
  capture?: boolean
  check?: (mobile: FrameLocator) => Promise<void>
  exercise?: (mobile: FrameLocator) => Promise<Locator>
}

function sceneGroup(group: Group, title: `Mobile/${string}`) {
  const prefix = title.toLowerCase().replace('/', '-')
  return (
    story: string,
    target: Text | Target,
    options?: Pick<Scene, 'capture' | 'check' | 'exercise'>
  ): Scene => ({
    id: `${prefix}--${story}`,
    title,
    group,
    visible: typeof target === 'function' ? target : (mobile) => visibleText(mobile, target),
    ...options
  })
}

function visibleText(mobile: FrameLocator, text: Text) {
  return mobile.getByText(text, { exact: true })
}

function button(name: string): Target {
  return (mobile) => mobile.getByRole('button', { name, exact: true })
}

function rootTab(name: string): Target {
  return (mobile) => mobile.getByRole('tablist').getByRole('tab', { name, exact: true })
}

function notificationSwitch(checked: boolean): Target {
  return (mobile) =>
    mobile.getByRole('switch', { name: 'Enable notifications', exact: true, checked })
}

async function expectSpinner(mobile: FrameLocator) {
  await expect(mobile.getByRole('progressbar')).toBeVisible()
}

function checkMcpServerEditor(name: string, busy: boolean) {
  return async (mobile: FrameLocator) => {
    const fields = [
      [mobile.getByRole('textbox', { name: 'Server name', exact: true }), name, !busy],
      [
        mobile.getByRole('textbox', { name: 'Server URL', exact: true }),
        'https://docs.example.invalid/mcp',
        !busy
      ],
      [mobile.getByRole('textbox', { name: 'Header name', exact: true }), 'Authorization', false],
      [mobile.getByPlaceholder('Saved value (leave blank to keep)', { exact: true }), '', !busy]
    ] as const
    for (const [field, value, editable] of fields) {
      await expect(field).toBeVisible()
      await expect(field).toHaveValue(value)
      await expect(field).toBeEditable({ editable })
    }
    for (const name of ['Save server', 'Cancel', 'Add header', 'Remove value']) {
      const control = button(name)(mobile)
      await expect(control).toBeVisible()
      await (busy ? expect(control).toBeDisabled() : expect(control).toBeEnabled())
    }
  }
}

const hosts = sceneGroup('home', 'Mobile/Hosts')
const preferences = sceneGroup('settings', 'Mobile/Preferences')
const diagnostics = sceneGroup('diagnostics', 'Mobile/Diagnostics')
const onboarding = sceneGroup('pairing', 'Mobile/Onboarding')
const attention = sceneGroup('attention', 'Mobile/Attention')
const shell = sceneGroup('shell', 'Mobile/Shell')

export const shellScenes = [
  hosts('unpaired', 'Connect your desktop'),
  hosts('paired', 'Connected · Direct · LAN', {
    capture: true,
    exercise: async (mobile) => {
      await mobile.getByLabel('Actions for Studio Mac', { exact: true }).click({ timeout: 5_000 })
      return visibleText(mobile, 'Network diagnostics')
    }
  }),
  hosts('failed-credentials', 'Tap to re-pair with your desktop'),
  hosts('authentication-rejected', 'Pairing invalid — re-pair with your desktop'),
  hosts('temporarily-unavailable', 'Pairing temporarily unavailable'),
  hosts('host-actions', 'Disconnect'),
  hosts('remove-host', 'Remove Host'),
  hosts('usage', 'Agents spawned'),
  hosts('automations', 'Connect to a computer to see its automations.'),
  hosts('root-navigation', rootTab('Hosts'), {
    capture: true,
    check: async (mobile) => {
      await expect(rootTab('Needs you')(mobile).getByText('3', { exact: true })).toBeVisible()
      await expect(rootTab('Avatar')(mobile)).toBeVisible()
      await expect(rootTab('Bots')(mobile)).toBeVisible()
      await expect(mobile.locator('[data-last-request]')).toBeHidden()
    },
    exercise: async (mobile) => {
      // RN Web drops accessibilityState.selected here. Prove selection through real presses:
      // an inactive tab requests navigation, while pressing the active tab leaves it alone.
      const avatarRequest = mobile.locator('[data-last-request="/avatar"]')
      await rootTab('Avatar')(mobile).click({ timeout: 5_000 })
      await expect(avatarRequest).toBeVisible()
      await rootTab('Hosts')(mobile).click({ timeout: 5_000 })
      return avatarRequest
    }
  }),

  preferences('settings-menu', 'Workspace tools'),
  preferences('appearance-system', 'Display language', {
    check: async (mobile) => {
      const themeOptions = mobile.getByRole('radiogroup').first()
      // The radio's checkmark is rendered even though RN Web drops accessibilityState.checked.
      const system = themeOptions.getByRole('radio', { name: 'System', exact: true })
      await expect(system).toBeVisible()
      await expect(system.locator('svg')).toBeVisible()
      await expect(themeOptions.locator('svg')).toHaveCount(1)
    }
  }),
  preferences('appearance-light', 'Light theme', { capture: true }),
  preferences(
    'terminal-unpaired',
    'No paired desktops yet. Pair one to control terminal behavior.'
  ),
  preferences('terminal-paired', 'After 5 minutes'),
  preferences('voice-disconnected', 'Connect to a desktop to manage voice settings.'),
  preferences('voice-configured', 'Whisper Small'),
  preferences('voice-load-error', 'Could not load voice settings from Studio Mac.'),
  preferences('notifications-enabled', notificationSwitch(true)),
  preferences('notifications-disabled', notificationSwitch(false)),
  preferences('notifications-blocked', 'Notifications are disabled in system settings.'),
  preferences('chat-ui-enabled', 'On'),
  preferences('chat-ui-disabled', 'Off'),
  preferences('browser-desktop', 'Quirky browser on desktop'),
  preferences('browser-phone', 'Phone browser'),
  preferences('about', /github\.com\/zpyoung\/quirky/),

  diagnostics('troubleshoot', 'Run diagnostics', {
    capture: true,
    exercise: async (mobile) => {
      await visibleText(mobile, 'Run diagnostics').click({ timeout: 5_000 })
      return visibleText(mobile, 'Unexpected response')
    }
  }),
  diagnostics('checks-running', 'Running…'),
  diagnostics('check-results', 'Unexpected response'),
  diagnostics('network-reconnecting', 'WebSocket connect timeout'),
  diagnostics('network-connected', 'Connection is healthy via LAN/direct.'),
  diagnostics('network-no-events', /^No connection events yet\./),
  diagnostics('network-no-host', 'No paired hosts.'),
  diagnostics('edit-host', 'Connects to ws://studio-workstation.example:6768', {
    exercise: async (mobile) => {
      await button('Save host')(mobile).click({ timeout: 5_000 })
      return visibleText(mobile, 'Studio workstation')
    }
  }),
  diagnostics('edit-host-invalid-address', 'Port must be 1–65535.', {
    check: async (mobile) => expect(button('Save host')(mobile)).toBeDisabled()
  }),
  diagnostics('edit-host-save-failure', 'Could not save host changes. Try again.'),

  onboarding('session-choice', 'How should sessions open?', {
    capture: true,
    exercise: async (mobile) => {
      await button('Open sessions in Chat UI')(mobile).click({ timeout: 5_000 })
      return visibleText(mobile, 'Don’t miss when an agent needs you')
    }
  }),
  onboarding('permissions', 'Don’t miss when an agent needs you'),
  onboarding('session-busy', 'How should sessions open?', {
    check: async (mobile) => expect(button('Open sessions in Chat UI')(mobile)).toBeDisabled()
  }),
  onboarding('permissions-busy', 'Don’t miss when an agent needs you', {
    check: async (mobile) => expect(button('Enable agent notifications')(mobile)).toBeDisabled()
  }),
  onboarding('session-failure', 'Your choice could not be saved. Try again.'),
  onboarding('permissions-failure', 'Notification settings could not be updated. Try again.'),
  onboarding('manual-pairing', 'Paste pairing code', {
    check: async (mobile) =>
      expect(mobile.getByPlaceholder('quirky://pair?code=... or paste the code')).toBeVisible()
  }),
  onboarding('invalid-code', 'Not a valid pairing code'),
  onboarding('missing-code', 'Missing pairing code'),
  onboarding('confirmation', 'Pair with this desktop?'),

  attention('needs-you-empty', /Nothing needs you/),
  attention('needs-you-waiting', 'Review the release candidate', { capture: true }),
  attention('needs-you-recent', 'Release checks passed', {
    exercise: async (mobile) => {
      await button('Clear all')(mobile).click({ timeout: 5_000 })
      return visibleText(mobile, 'Nothing needs you')
    }
  }),
  attention('needs-you-unavailable', /No contact with Studio Mac/),
  attention('avatar-loading', 'Avatar', { check: expectSpinner }),
  attention('avatar-waiting', 'Review the release candidate'),
  attention('avatar-disabled', /The avatar is switched off/),
  attention('avatar-unavailable', /This desktop has no avatar/),
  attention('avatar-rules-empty', /No standing rules yet/),
  attention('avatar-rules-loading', 'Rules', { check: expectSpinner }),
  attention('avatar-rules-populated', 'Summarize green checks without interrupting me'),
  attention('avatar-rules-unavailable', /Connect to the desktop to see the avatar.s rules/),
  attention('bots-empty', /No bots yet/),
  attention('bots-loading', 'Bots', { check: expectSpinner }),
  attention('bots-populated', 'Release steward'),
  attention('bots-unavailable', /Connect to the bot.s Mac to refresh/),

  shell('checking-host', 'Checking host'),
  shell('download-progress', /2\.5 of 8\.0 MB$/),
  shell('opening-workspace', 'Opening workspace'),
  shell('waiting-for-first-frame', (mobile) =>
    mobile.getByTestId('mobile-web-shell-cover').getByText('Opening workspace', { exact: true })
  ),
  shell('offline', 'Connect to this host to download the latest app'),
  shell('download-failed', 'The latest app could not be downloaded from this host.', {
    capture: true,
    exercise: async (mobile) => {
      await visibleText(mobile, 'Try again').click({ timeout: 5_000 })
      return visibleText(mobile, 'Downloading the latest app')
    }
  }),
  shell('workspace-stopped', 'The workspace stopped responding.'),
  shell('workspace-could-not-open', 'The downloaded app could not be opened.'),
  shell('profile-unreadable', 'Could not read this host on your device. Try again.'),
  shell('status-unreadable', "Could not read this host's status. Go back and reopen it."),
  shell('unsupported-web-view', "This device's WebView is too old to open the workspace safely."),
  shell('update-mobile', 'Update Quirky Mobile'),
  shell('update-desktop', 'Update Quirky on your computer'),
  shell('refresh-workspace', 'Refresh the mobile workspace'),
  shell('route-unavailable', 'This workspace screen is not available on this host.', {
    exercise: async (mobile) => {
      await button('Back to hosts')(mobile).click({ timeout: 5_000 })
      return visibleText(mobile, 'Connect your desktop')
    }
  }),
  shell(
    'workspace-server-unreachable',
    (mobile) =>
      mobile
        .getByTestId('mobile-web-page-route-unavailable')
        .getByText("Your phone can't reach this workspace's server through this desktop.", {
          exact: true
        }),
    {
      exercise: async (mobile) => {
        const back = mobile
          .getByTestId('mobile-web-page-route-unavailable')
          .getByRole('button', { name: 'Back to workspaces', exact: true })
        await expect(back).toBeVisible()
        await back.click({ timeout: 5_000 })
        return visibleText(mobile, 'Workspace route: /h/storybook-shell')
      }
    }
  ),
  shell(
    'cached-workspace-notice',
    "Couldn't download the latest app from this host. Showing the last version that worked."
  ),
  shell('mcp-servers-offline', 'Connect to the host to manage its MCP servers.'),
  shell(
    'mcp-server-editor',
    (mobile) => mobile.getByRole('heading', { name: 'Add MCP server', exact: true }),
    {
      check: async (mobile) => {
        for (const name of ['Server name', 'Server URL']) {
          const field = mobile.getByRole('textbox', { name, exact: true })
          await expect(field).toBeVisible()
          await expect(field).toHaveValue('')
          await expect(field).toBeEditable()
        }
        await expect(visibleText(mobile, 'This host cannot save new secret values.')).toBeVisible()
      }
    }
  ),
  shell(
    'mcp-server-editor-populated',
    (mobile) => mobile.getByRole('heading', { name: 'Edit MCP server', exact: true }),
    {
      check: checkMcpServerEditor('studio-docs', false),
      exercise: async (mobile) => {
        await mobile
          .getByRole('textbox', { name: 'Server name', exact: true })
          .fill('studio-docs-v2')
        await button('Save server')(mobile).click({ timeout: 5_000 })
        return visibleText(mobile, 'Saved studio-docs-v2 in this preview.')
      }
    }
  ),
  shell(
    'mcp-server-editor-saving',
    (mobile) => mobile.getByRole('heading', { name: 'Edit MCP server', exact: true }),
    { check: checkMcpServerEditor('Studio Docs', true) }
  ),
  shell('plugin-catalog', 'System Explorer'),
  shell('plugin-catalog-empty', 'No enabled main-area plugin panels on this host.'),
  shell('plugin-catalog-offline', 'Connect to a compatible host to see its plugins.'),
  shell('plugin-panel-closed', 'The plugin panel closed or its host disconnected.')
]

export async function openShellScene(page: Page, origin: string, scene: Scene) {
  const url = new URL('/iframe.html', origin)
  url.searchParams.set('id', scene.id)
  url.searchParams.set('viewMode', 'story')
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 15_000 })

  const selector = `iframe[title="Quirky mobile shell: ${scene.group}"]`
  return { iframe: page.locator(selector), mobile: page.frameLocator(selector) }
}
