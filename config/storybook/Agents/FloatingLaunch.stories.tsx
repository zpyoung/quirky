import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { ChatUnavailableDialog } from '@/components/chat-plugin/ChatUnavailableDialog'
import { FloatingTerminalWindowControls } from '@/components/floating-terminal/FloatingTerminalWindowControls'
import type { AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { NewWorkspaceComposerAgentSection } from '@/components/new-workspace/NewWorkspaceComposerAgentSection'
import { AgentDefaultSetting } from '@/components/settings/AgentDefaultSetting'
import { SourceControlRecipeAgentPicker } from '@/components/source-control/SourceControlRecipeAgentPicker'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { useAppStore } from '@/store'
import type { SourceControlActionRecipe } from '../../../src/shared/source-control-ai-actions'
import { useAgentFixture } from './agent-data'
import {
  floatingLaunchTabs,
  seedFloatingLaunch,
  type FloatingLaunchScenario
} from './floating-data'

const configure = 'Configure a new agent in the floating workspace'
const openCodex = 'Open Codex in floating workspace'
const launchSetup = 'Agent launch setup'
const detected = new Set(['codex', 'claude'])
const catalog = getAgentCatalog().filter(({ id }) => detected.has(id))

function FloatingControls() {
  const [maximized, setMaximized] = useState(false)
  const [open, setOpen] = useState(true)
  return (
    <>
      {open && (
        <FloatingTerminalWindowControls
          maximized={maximized}
          onToggleMaximized={() => setMaximized((current) => !current)}
          onMinimize={() => setOpen(false)}
        />
      )}
      <ChatUnavailableDialog />
    </>
  )
}

function CommitMessageRecipe({ disabled }: { disabled: boolean }) {
  const [recipe, setRecipe] = useState<SourceControlActionRecipe>(() =>
    disabled ? { agentId: 'codex' } : {}
  )
  const defaultAgent = useAppStore((state) => state.settings?.defaultTuiAgent)
  return (
    <div className="w-full max-w-sm">
      <SourceControlRecipeAgentPicker
        actionId="commitMessage"
        selectedAgent={recipe.agentId}
        launchOptions={recipe.launchOptions}
        defaultAgent={defaultAgent}
        disabled={disabled}
        onAgentChange={(agentId, launchOptions) => setRecipe({ agentId, launchOptions })}
        onLaunchOptionsChange={(launchOptions) =>
          setRecipe((current) => ({ ...current, launchOptions }))
        }
      />
    </div>
  )
}

function WorkspaceAgentChoice() {
  const [pick, setPick] = useState<AgentLaunchPick>({ agent: 'codex' })
  const [setupOnly, setSetupOnly] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const defaultAgent = useAppStore((state) => state.settings?.defaultTuiAgent ?? null)
  const updateSettings = useAppStore((state) => state.updateSettings)
  return (
    <div className="w-full max-w-sm">
      <NewWorkspaceComposerAgentSection
        quickAgent={null}
        onQuickAgentChange={(agent) => setPick({ agent })}
        launchPick={pick}
        onLaunchPickChange={(next) => {
          setPick(next)
          setSetupOnly(false)
        }}
        selectedRepoExecutionHostId="local"
        selectedRepoConnectionId={null}
        quickSetupOnly={setupOnly}
        onQuickSetupOnlySelect={() => {
          setPick({ agent: null })
          setSetupOnly(true)
        }}
        onOpenAgentSettings={() => setSettingsOpen(true)}
        createDisabled
        onCreate={() => undefined}
        advancedOpen={advanced}
        onToggleAdvanced={() => setAdvanced((current) => !current)}
      />
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent>
          <DialogTitle>Agent settings</DialogTitle>
          <DialogDescription>Set the default agent for new launches.</DialogDescription>
          <AgentDefaultSetting
            defaultAgent={defaultAgent}
            catalog={catalog}
            detectedIds={detected}
            enabledDetectedAgents={catalog}
            description="Choose an installed agent to use by default."
            onSetDefault={(agent) => void updateSettings({ defaultTuiAgent: agent })}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}

function FloatingLaunch({ scenario }: { scenario: FloatingLaunchScenario }) {
  const ready = useAgentFixture(scenario, seedFloatingLaunch)
  if (!ready) {
    return null
  }
  return (
    <main className="min-h-[36rem] p-4">
      {scenario === 'recipe' || scenario === 'recipe-disabled' ? (
        <CommitMessageRecipe disabled={scenario === 'recipe-disabled'} />
      ) : scenario === 'workspace' ? (
        <WorkspaceAgentChoice />
      ) : (
        <FloatingControls />
      )}
    </main>
  )
}

const meta = {
  title: 'Agents/Floating Launch',
  tags: ['autodocs'],
  args: { scenario: 'agent' },
  render: ({ scenario }) => <FloatingLaunch key={scenario} scenario={scenario} />
} satisfies Meta<{ scenario: FloatingLaunchScenario }>
export default meta

type Story = StoryObj<typeof meta>

export const DefaultAgent: Story = {
  async play({ canvas, userEvent }) {
    const launch = await canvas.findByRole('button', { name: openCodex })
    launch.focus()
    await expect(launch).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(floatingLaunchTabs().map((tab) => tab.launchAgent)).toEqual(['codex'])
    await userEvent.click(canvas.getByRole('button', { name: 'Maximize floating workspace' }))
    const restore = canvas.getByRole('button', { name: 'Restore floating workspace' })
    await expect(restore).toHaveAttribute('aria-pressed', 'true')
    await userEvent.keyboard(' ')
    await expect(
      canvas.getByRole('button', { name: 'Maximize floating workspace' })
    ).toHaveAttribute('aria-pressed', 'false')
  }
}

export const ChooseAgent: Story = {
  args: { scenario: 'picker-only' },
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = await canvas.findByRole('button', { name: configure })
    await expect(canvas.queryByRole('button', { name: openCodex })).not.toBeInTheDocument()
    await userEvent.click(trigger)
    const portal = within(canvasElement.ownerDocument.body)
    const dialog = await waitFor(() => {
      const current = portal.getByRole('dialog', { name: launchSetup })
      expect(current).toBeVisible()
      return current
    })
    const setup = within(dialog)
    // With no default, the picker starts on the first detected agent (Claude).
    await expect(setup.getByRole('button', { name: 'Claude' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    const codex = setup.getByRole('button', { name: 'Codex' })
    await userEvent.click(codex)
    await expect(codex).toHaveAttribute('aria-pressed', 'true')
    // A row tooltip is its own dismissable layer and can consume the picker's Escape.
    await userEvent.hover(setup.getByRole('button', { name: 'Done' }))
    await waitFor(() =>
      expect(portal.queryByRole('tooltip', { name: 'Codex' })).not.toBeInTheDocument()
    )
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
    await expect(floatingLaunchTabs()).toEqual([])

    await userEvent.keyboard('{Enter}')
    const reopened = within(await portal.findByRole('dialog', { name: launchSetup }))
    await expect(reopened.getByRole('button', { name: 'Codex' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    await userEvent.click(reopened.getByRole('button', { name: 'Claude' }))
    const done = reopened.getByRole('button', { name: 'Done' })
    await expect(done).toBeEnabled()
    await userEvent.click(done)
    await waitFor(() =>
      expect(portal.queryByRole('dialog', { name: launchSetup })).not.toBeInTheDocument()
    )
    await expect(floatingLaunchTabs().map((tab) => tab.launchAgent)).toEqual(['claude'])
  }
}

export const ChatDisabled: Story = {
  args: { scenario: 'chat-disabled' },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Open Chat in floating workspace' })
    )
    const portal = within(canvasElement.ownerDocument.body)
    const dialog = await portal.findByRole('dialog', { name: 'Quirky Chat' })
    await waitFor(() => {
      const currentDialog = portal.getByRole('dialog', { name: 'Quirky Chat' })
      expect(within(currentDialog).getByText(/Chat is disabled/)).toBeVisible()
    })
    await expect(within(dialog).getByRole('button', { name: 'Enable Chat' })).toBeEnabled()
    await expect(within(dialog).getByRole('button', { name: 'Start in terminal' })).toBeEnabled()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(floatingLaunchTabs()).toEqual([])
  }
}

export const CommitMessageAgent: Story = {
  args: { scenario: 'recipe' },
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('Use default agent')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Agent' }))
    const portal = within(canvasElement.ownerDocument.body)
    const setupDialog = await portal.findByRole('dialog', { name: launchSetup })
    const setup = within(setupDialog)
    const custom = setup.getByRole('button', { name: 'Custom command' })
    await userEvent.click(custom)
    await expect(custom).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(setup.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(setupDialog).not.toBeInTheDocument())
    const reset = canvas.getByRole('button', { name: 'Use default agent' })
    await expect(reset).toBeVisible()
    await userEvent.click(reset)
    await expect(
      canvas.queryByRole('button', { name: 'Use default agent' })
    ).not.toBeInTheDocument()
    await expect(canvas.getByText('Use default agent')).toBeVisible()
  }
}

export const CommitMessageAgentDisabled: Story = {
  args: { scenario: 'recipe-disabled' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: 'Agent' })).toBeDisabled()
    await expect(
      canvas.queryByRole('button', { name: 'Use default agent' })
    ).not.toBeInTheDocument()
  }
}

export const WorkspaceAgentOrSetupOnly: Story = {
  args: { scenario: 'workspace' },
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('Agent [Optional]')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /^Codex(?: · |$)/ }))
    const portal = within(canvasElement.ownerDocument.body)
    const setupDialog = await portal.findByRole('dialog', { name: launchSetup })
    const setup = within(setupDialog)
    await userEvent.click(setup.getByRole('button', { name: 'Claude' }))
    await userEvent.click(setup.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(setupDialog).not.toBeInTheDocument())
    const claudeSummary = /^Claude(?: · |$)/
    await expect(canvas.getByRole('button', { name: claudeSummary })).toBeVisible()

    const clear = canvas.getByRole('button', { name: 'Setup only' })
    clear.focus()
    await userEvent.keyboard('{Enter}')
    await expect(clear).not.toBeInTheDocument()
    await expect(canvas.queryByRole('button', { name: claudeSummary })).not.toBeInTheDocument()

    await userEvent.click(canvas.getByRole('button', { name: 'Open agent settings' }))
    const settings = await portal.findByRole('dialog', { name: 'Agent settings' })
    const codex = within(settings).getByRole('button', { name: 'Codex' })
    const claude = within(settings).getByRole('button', { name: 'Claude' })
    await expect(codex).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(claude)
    await expect(claude).toHaveAttribute('aria-pressed', 'true')
    await expect(codex).toHaveAttribute('aria-pressed', 'false')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(settings).not.toBeInTheDocument())
  }
}
