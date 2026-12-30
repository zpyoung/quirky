import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { ShortcutsPane } from '@/components/settings/ShortcutsPane'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import type { KeybindingFileSnapshot } from '../../../src/shared/keybindings'
import { interfaceSettings, useInterfaceFixture } from './interface-data'

function ShortcutFixture({
  mode
}: {
  mode: 'default' | 'customized' | 'conflict' | 'diagnostics' | 'save-failure'
}) {
  const ready = useInterfaceFixture(() => {
    const pluginState = usePluginPanelsStore.getState()
    usePluginPanelsStore.setState({ fetchStatus: 'ready', plugins: [] })
    const platform = getShortcutPlatform() === 'darwin' ? 'darwin' : 'linux'
    const overrides: KeybindingFileSnapshot['overrides'] =
      mode === 'conflict'
        ? { 'tab.newTerminal': ['Mod+Shift+F8'], 'tab.close': ['Mod+Shift+F8'] }
        : mode === 'customized'
          ? { 'tab.newTerminal': ['Mod+Shift+F8'] }
          : {}
    let snapshot: KeybindingFileSnapshot = {
      path: '/home/story/.quirky/keybindings.json',
      platform,
      exists: true,
      overrides,
      commonOverrides: {},
      platformOverrides: { [platform]: overrides },
      diagnostics:
        mode === 'diagnostics'
          ? [{ severity: 'error', message: 'Unknown shortcut action: tab.newTermnal.' }]
          : []
    }
    let saveFailed = false
    const reload = async () => {
      snapshot = { ...snapshot, diagnostics: [] }
      return snapshot
    }
    return {
      store: {
        settings: interfaceSettings(),
        settingsSearchQuery: '',
        keybindings: overrides,
        keybindingSnapshot: snapshot,
        updateSettings: async (updates) => {
          useAppStore.setState((state) => ({
            settings: { ...(state.settings ?? interfaceSettings()), ...updates }
          }))
        },
        ensureKeybindingsFile: async () => null
      },
      api: {
        ui: { setShortcutRecorderFocused: () => {} },
        app: { getMacCapturedDigitRowChords: async () => [] },
        keybindings: {
          reload,
          openFile: async () => snapshot,
          revealFile: async () => snapshot,
          setAction: async ({ actionId, bindings }) => {
            if (mode === 'save-failure' && !saveFailed) {
              saveFailed = true
              throw new Error('Shortcut could not be saved.')
            }
            const next = { ...snapshot.overrides }
            if (bindings === null) {
              delete next[actionId]
            } else {
              next[actionId] = bindings
            }
            snapshot = { ...snapshot, overrides: next, platformOverrides: { [platform]: next } }
            return snapshot
          }
        }
      },
      cleanup: () =>
        usePluginPanelsStore.setState({
          fetchStatus: pluginState.fetchStatus,
          plugins: pluginState.plugins
        })
    }
  })
  return ready ? (
    <div className="mx-auto h-[min(850px,100vh)] max-w-6xl p-6">
      <ShortcutsPane />
    </div>
  ) : null
}

const meta = { title: 'Settings/Shortcuts', component: ShortcutsPane } satisfies Meta<
  typeof ShortcutsPane
>
export default meta
type Story = StoryObj

export const KeyboardShortcuts: Story = {
  render: () => <ShortcutFixture mode="default" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole('textbox', { name: 'Find shortcuts' }),
      'New terminal tab'
    )
    const record = canvas.getByRole('button', { name: 'Change shortcut for New terminal tab' })
    await userEvent.click(record)
    await expect(
      canvas.getByRole('button', { name: /Press shortcut keys for New terminal tab/ })
    ).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await expect(
      canvas.getByRole('button', { name: 'Change shortcut for New terminal tab' })
    ).toBeVisible()
  }
}

export const NoMatchingShortcuts: Story = {
  render: () => <ShortcutFixture mode="default" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole('textbox', { name: 'Find shortcuts' }),
      'no-shortcut-named-this'
    )
    await expect(canvas.getByText('No shortcuts match those filters.')).toBeVisible()
  }
}

export const DisabledShortcut: Story = {
  render: () => <ShortcutFixture mode="default" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole('textbox', { name: 'Find shortcuts' }),
      'New terminal tab'
    )
    await userEvent.hover(canvas.getByText('New terminal tab', { exact: true }))
    await userEvent.click(canvas.getByRole('button', { name: 'Disable New terminal tab' }))
    await expect(
      await canvas.findByRole('button', { name: 'Enable New terminal tab' })
    ).toBeVisible()
  }
}

export const ConflictingShortcuts: Story = {
  render: () => <ShortcutFixture mode="conflict" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole('textbox', { name: 'Find shortcuts' }),
      'New terminal tab'
    )
    await expect(await canvas.findByText(/conflicts with .*Close active tab/)).toBeVisible()
  }
}

export const ResetCustomizedShortcut: Story = {
  render: () => <ShortcutFixture mode="customized" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole('textbox', { name: 'Find shortcuts' }),
      'New terminal tab'
    )
    const reset = canvas.getByRole('button', { name: 'Reset New terminal tab to default' })
    await userEvent.hover(canvas.getByText('New terminal tab', { exact: true }))
    await userEvent.click(reset)
    await waitFor(() => expect(reset).not.toBeInTheDocument())
    await expect(
      canvas.getByRole('button', { name: 'Change shortcut for New terminal tab' })
    ).toBeVisible()
  }
}

export const ShortcutSaveFailed: Story = {
  render: () => <ShortcutFixture mode="save-failure" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole('textbox', { name: 'Find shortcuts' }),
      'New terminal tab'
    )
    await userEvent.click(
      canvas.getByRole('button', { name: 'Change shortcut for New terminal tab' })
    )
    const mod = getShortcutPlatform() === 'darwin' ? 'Meta' : 'Control'
    const chord = `{${mod}>}{Shift>}{F8}{/Shift}{/${mod}}`
    await userEvent.keyboard(chord)
    await expect(await canvas.findByText('Shortcut could not be saved.')).toBeVisible()
    await userEvent.keyboard(chord)
    await expect(
      await canvas.findByRole('button', { name: 'Reset New terminal tab to default' })
    ).toBeInTheDocument()
  }
}

export const KeybindingFileDiagnostics: Story = {
  render: () => <ShortcutFixture mode="diagnostics" />,
  play: async ({ canvas, userEvent, canvasElement }) => {
    const diagnostic = await canvas.findByText('Unknown shortcut action: tab.newTermnal.')
    await expect(diagnostic).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Open keybindings file menu' }))
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('menuitem', {
        name: 'Reload from Disk'
      })
    )
    await waitFor(() => expect(diagnostic).not.toBeInTheDocument())
  }
}
