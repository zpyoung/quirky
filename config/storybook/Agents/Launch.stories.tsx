import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import AgentLaunchPicker, { type AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { useAppStore } from '@/store'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { forgetHostModelCatalogSnapshots } from '@/runtime/host-model-catalog-snapshots'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import { storyEnvironment } from '../environment'
import {
  agentWorkspace,
  launchCatalog,
  rpcSuccess,
  sampleRuntimeStatus,
  seedAgentBridge,
  seedAgentSettings,
  seedAgentStore,
  useAgentFixture
} from './agent-data'

const detected: TuiAgent[] = ['codex', 'claude']
const missing: TuiAgent[] = ['codex']
const entries = getAgentCatalog().filter(({ id }) => detected.includes(id))
const localTarget = { kind: 'local', worktreeId: agentWorkspace.id } as const
const remoteTarget = { kind: 'ssh', connectionId: 'agent-story-build-host' } as const

type LaunchProps = { state?: 'detected' | 'missing' | 'override' | 'stale' | 'remote' }

function LaunchStory({ state = 'detected' }: LaunchProps) {
  const [value, setValue] = useState<AgentLaunchPick>(() => ({
    agent: state === 'missing' ? 'claude' : 'codex',
    ...(state === 'override' ? { overrides: { model: 'atlas-deep' } } : {}),
    ...(state === 'stale' ? { overrides: { model: 'atlas-retired' } } : {})
  }))
  const [defaultAgent, setDefaultAgent] = useState<TuiAgent | 'blank' | null>('codex')
  const ready = useAgentFixture(state, setupLaunch)
  if (!ready) {
    return null
  }
  return (
    // The normal install link remains visible, but the story never leaves Storybook.
    <div
      className="w-[min(100%,30rem)] p-4"
      onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('a')) {
          event.preventDefault()
        }
      }}
    >
      <AgentLaunchPicker
        value={value}
        onValueChange={setValue}
        target={state === 'remote' ? remoteTarget : localTarget}
        agents={entries}
        detectedAgents={state === 'missing' ? undefined : detected}
        defaultAgent={defaultAgent}
        onSetDefault={setDefaultAgent}
        onOpenManageAgents={() => undefined}
      />
    </div>
  )
}

function setupLaunch(state: NonNullable<LaunchProps['state']>): () => void {
  const restoreDetection =
    state === 'missing'
      ? seedAgentStore({
          detectedAgentIds: missing,
          refreshDetectedAgents: async () => {
            useAppStore.setState({ detectedAgentIds: detected })
            return detected
          }
        })
      : undefined
  const restoreSettings = seedAgentSettings({
    agentLaunchDefaults: { codex: { model: 'atlas-balanced' } }
  })
  const restore = seedAgentBridge({
    runtime: {
      call: async ({ method }) => {
        if (method !== 'agentSession.modelCatalog') {
          throw new Error(`Unexpected launch story request: ${method}`)
        }
        return rpcSuccess(launchCatalog)
      },
      getStatus: async () => sampleRuntimeStatus
    }
  })
  return () => {
    forgetHostModelCatalogSnapshots({ kind: 'local' }, detected)
    restore()
    restoreSettings()
    restoreDetection?.()
  }
}

const meta = {
  title: 'Agents/Launch',
  component: LaunchStory,
  render: (args, { globals }) => {
    const state =
      args.state ?? (storyEnvironment(globals).connection === 'remote' ? 'remote' : 'detected')
    return <LaunchStory key={state} state={state} />
  }
} satisfies Meta<typeof LaunchStory>
export default meta

type Story = StoryObj<typeof meta>

export const DetectedAgents: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const trigger = await canvas.findByRole('button', { name: /^Codex/ })
    await userEvent.click(trigger)
    const portal = within(canvasElement.ownerDocument.body)
    const dialog = await waitFor(() => {
      const current = portal.getByRole('dialog', { name: 'Agent launch setup' })
      expect(current).toBeVisible()
      return current
    })
    const setup = within(dialog)
    await expect(setup.getByRole('button', { name: 'Claude' })).toBeEnabled()
    await expect(await setup.findByRole('radio', { name: /Atlas Balanced/ })).toBeChecked()
    // Move focus off the auto-focused agent row: its tooltip can consume Escape.
    await userEvent.click(setup.getByRole('textbox', { name: 'Search models and agents' }))
    await waitFor(() =>
      expect(portal.queryByRole('tooltip', { name: 'Codex' })).not.toBeInTheDocument()
    )
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
  }
}

export const MissingAgent: Story = {
  args: { state: 'missing' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Claude/ }))
    const setup = within(
      await within(canvasElement.ownerDocument.body).findByRole('dialog', {
        name: 'Agent launch setup'
      })
    )
    await waitFor(() => expect(setup.getByText(/isn’t installed on this Mac/)).toBeVisible())
    await expect(setup.getByRole('button', { name: 'Done' })).toBeDisabled()
    await userEvent.click(setup.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(setup.getByRole('radio', { name: /Atlas Balanced/ })).toBeVisible())
    await expect(setup.getByRole('button', { name: 'Done' })).toBeEnabled()
  }
}

export const ModelOverride: Story = {
  args: { state: 'override' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Codex/ }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Agent launch setup'
    })
    const setup = within(dialog)
    const override = await setup.findByRole('radio', { name: /Atlas Deep/ })
    await expect(override).toBeChecked()
    await userEvent.click(setup.getByRole('radio', { name: 'Default' }))
    await expect(override).not.toBeChecked()
    await userEvent.click(setup.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(canvas.getByRole('button', { name: /Codex.*Atlas Balanced/ })).toBeVisible()
  }
}

export const StaleModelOverride: Story = {
  args: { state: 'stale' },
  play: async ({ canvas }) => {
    await waitFor(() =>
      expect(canvas.getByRole('status')).toHaveTextContent('atlas-retired isn’t listed')
    )
  }
}

export const SshHostDefaults: Story = {
  args: { state: 'remote' },
  globals: { connection: 'remote' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Codex/ }))
    const setup = within(
      await within(canvasElement.ownerDocument.body).findByRole('dialog', {
        name: 'Agent launch setup'
      })
    )
    await waitFor(() =>
      expect(setup.getByText(/Model and effort are not available on SSH hosts/)).toBeVisible()
    )
  }
}
