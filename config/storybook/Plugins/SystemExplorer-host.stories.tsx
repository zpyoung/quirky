import { useLayoutEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { WorkspacePluginSlots } from '@/components/plugin-tab/PluginNativeSlots'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { pluginPageTabId } from '@/lib/ensure-plugin-tab'
import { attachPanelNavigation, type PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import {
  entryWorkspace,
  explorerGeneration,
  explorerPlugin,
  explorerTabKey
} from './SystemExplorer-data'
import { renderExplorer } from './SystemExplorer-views'

const destination = {
  tabId: pluginPageTabId(explorerTabKey),
  generation: explorerGeneration
}

type Args = { disabled: boolean }

function WorkspaceEntryFixture({ onTarget }: { onTarget: (target: PanelSlotTarget) => void }) {
  useLayoutEffect(() => {
    const { activeWorktreeId, activeView, activePluginPage } = useAppStore.getState()
    const { plugins } = usePluginPanelsStore.getState()
    const api = window.api
    const previous = Object.getOwnPropertyDescriptor(window, 'api')
    const invokeCommand: typeof window.api.plugins.invokeCommand = async ({
      pluginKey,
      commandId
    }) => {
      if (pluginKey !== explorerPlugin.pluginKey || commandId !== 'slot.open') {
        throw new Error('Only the System Explorer workspace slot is available in this story.')
      }
      return { panelId: 'explorer' }
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...api, plugins: { ...api?.plugins, invokeCommand } }
    })
    useAppStore.setState({ activeWorktreeId: null, activeView: 'terminal' })
    usePluginPanelsStore.setState({ plugins: [explorerPlugin] })
    const detach = attachPanelNavigation(destination, (command) => {
      if (typeof command !== 'string' && 'slotId' in command) {
        onTarget(command)
      }
    })
    return () => {
      detach()
      useAppStore.setState({ activeWorktreeId, activeView, activePluginPage })
      usePluginPanelsStore.setState({ plugins })
      if (previous) {
        Object.defineProperty(window, 'api', previous)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  }, [onTarget])

  return null
}

function WorkspaceEntryView({
  disabled,
  id,
  globals
}: Args & { id: string; globals: Record<string, unknown> }) {
  const [target, setTarget] = useState<PanelSlotTarget>()

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">Workspace actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <WorkspacePluginSlots workspace={entryWorkspace} host="local" disabled={disabled} />
        </DropdownMenuContent>
      </DropdownMenu>
      {target && renderExplorer({ screen: 'workspace', target }, { id, globals })}
      {/* Keep the fixture mounted until after the menu and panel clean up. */}
      <WorkspaceEntryFixture onTarget={setTarget} />
    </>
  )
}

const meta = {
  title: 'Plugins/System Explorer/Workspace Entry',
  tags: ['bundled'],
  parameters: {
    docs: {
      description: {
        component:
          'The bundled workspace contribution opens the real System Explorer panel with the selected workspace.'
      }
    }
  },
  render: (args, { id, globals }) => (
    <WorkspaceEntryView key={id} {...args} id={id} globals={globals} />
  )
} satisfies Meta<Args>

export default meta
type Story = StoryObj<Args>

export const WorkspaceEntry: Story = {
  args: { disabled: false },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const trigger = canvas.getByRole('button', { name: 'Workspace actions' })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    const body = canvasElement.ownerDocument.body
    const entry = await within(body).findByRole('menuitem', { name: 'System Explorer' })
    await userEvent.click(entry)
    await waitFor(() => expect(entry).not.toBeInTheDocument())
    await waitFor(() => expect(canvas.getByTitle('System Explorer')).toBeVisible())
  }
}

export const WorkspaceEntryDisabled: Story = {
  args: { disabled: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Workspace actions' }))
    const entry = await within(canvasElement.ownerDocument.body).findByRole('menuitem', {
      name: 'System Explorer'
    })
    await expect(entry).toHaveAttribute('aria-disabled', 'true')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(entry).not.toBeInTheDocument())
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Workspace actions' })).toHaveFocus()
    )
  }
}
