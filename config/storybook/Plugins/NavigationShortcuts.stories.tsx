import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { PluginKeybindingConsentPreview } from '@/components/settings/PluginKeybindingConsentPreview'
import { useAppStore } from '@/store'
import manifest from '../../../resources/plugins/launch/zpyoung.quirky-navigation-shortcuts/quirky-plugin.json'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import { pluginManifestSchema } from '../../../src/shared/plugins/plugin-manifest'

const { contributes } = pluginManifestSchema.parse(manifest)
const commands = contributes.commands.flatMap((command): PluginHostListEntry['commands'] => {
  if (!('action' in command) || !command.action) {
    return []
  }
  return [
    {
      id: command.id,
      title: command.title,
      context: command.context ?? 'global',
      handler: { type: 'built-in', action: command.action },
      keybindings: contributes.keybindings
        .filter(({ command: id }) => id === command.id)
        .map(({ key, when }) => ({ key, when: when ?? command.context ?? 'global' }))
    }
  ]
})

const meta = {
  title: 'Plugins/Navigation Shortcuts',
  args: { conflict: false },
  render: () => (
    <div className="max-w-xl p-4">
      <PluginKeybindingConsentPreview commands={commands} />
    </div>
  ),
  tags: ['bundled'],
  parameters: {
    docs: {
      description: {
        component: `${manifest.name} is bundled. Settings shows its proposed keyboard shortcuts and any existing bindings they replace before consent.`
      }
    }
  },
  beforeEach: ({ args }) => {
    const previous = useAppStore.getState().keybindings
    useAppStore.setState({
      keybindings: args.conflict ? { 'sidebar.explorer.toggle': ['Mod+Alt+G'] } : {}
    })
    return () => useAppStore.setState({ keybindings: previous })
  }
} satisfies Meta<{ conflict?: boolean }>
export default meta

type Story = StoryObj<{ conflict?: boolean }>

export const ProposedBindings: Story = {
  play: async ({ canvas }) => {
    const shortcuts = within(canvas.getByRole('region', { name: 'Keyboard shortcuts' }))
    await expect(shortcuts.getByText('Open Tasks')).toBeVisible()
    await expect(shortcuts.getByText('Toggle Search')).toBeVisible()
    await expect(shortcuts.getByText('Toggle Source Control')).toBeVisible()
    await expect(
      shortcuts.getAllByText('Runs in the app without requiring an active workspace.')
    ).toHaveLength(3)
  }
}

export const ReplacesExistingBinding: Story = {
  args: { conflict: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Replaces: Show Explorer')).toBeVisible()
  }
}
