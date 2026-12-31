import { useEffect, useId, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { Composer } from '@/components/chat/composer/Composer'
import { composerCommandsFor, workflowRequest } from '@/components/chat/composer/composer-commands'
import { deleteNativeChatComposerDraft } from '@/components/native-chat/native-chat-composer-draft-store'
import { ChatTurnEnvContext, type ChatTurnEnv } from '@/components/chat/turn/chat-turn-env'
import { usePluginPanelDialogStore } from '@/store/plugin-panel-dialog'
import { WorkflowSettings } from '@/components/settings/WorkflowSettings'
import { NewWorkflowMenuItems } from '@/components/tab-bar/QuickLaunchButton'
import { Button } from '@/components/ui/button'
import type { NewTabAgentMenuRow } from '@/lib/new-tab-agent-menu-rows'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { installStoryApi, ScopedStory } from '../Agents/dashboard-data'
import { chatTurnEnvironment } from '../Chat/chat-data'
import { storyEnvironment } from '../environment'
import { BrainstormFrame } from './brainstorm-frame'
import {
  brainstormRoute,
  idea,
  initialInstructions,
  initialRetention,
  installBrainstormCatalog,
  type BrainstormScene
} from './brainstorm-data'

const meta = {
  title: 'Plugins/Brainstorm',
  component: BrainstormFrame,
  tags: ['bundled', 'autodocs'],
  args: { initial: 'Questions', workspace: 'git' },
  parameters: {
    docs: {
      description: {
        component:
          'Bundled Brainstorm: the production workflow panel and native Chat controls, using local reading-queue fixtures. Approvals and launch selections never start an agent or write a spec.'
      }
    }
  },
  render: (args, { globals }) => {
    const environment = storyEnvironment(globals)
    const workspace = environment.workspace === 'folder' ? 'folder' : args.workspace
    return <BrainstormFrame key={`${args.initial}:${workspace}`} {...args} workspace={workspace} />
  }
} satisfies Meta<typeof BrainstormFrame>
export default meta

type Story = StoryObj<typeof meta>

async function expectPanel(canvasElement: HTMLElement, surface: 'transcript' | 'sidePanel') {
  await waitFor(async () => {
    const panel = canvasElement.querySelector(`iframe[data-workflow-panel="${surface}"]`)
    await expect(panel).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(panel).toHaveStyle({ opacity: '1' })
  })
}

function panelStory(initial: BrainstormScene): Story {
  return {
    args: { initial },
    play: ({ canvasElement }) => expectPanel(canvasElement, 'transcript')
  }
}

function railStory(initial: BrainstormScene): Story {
  return {
    args: { initial },
    play: async ({ canvas, canvasElement }) => {
      await expect(canvas.getByRole('complementary', { name: 'Brainstorm' })).toBeVisible()
      await expectPanel(canvasElement, 'transcript')
      await expectPanel(canvasElement, 'sidePanel')
    }
  }
}

export const Questions = panelStory('Questions')
export const Approaches = panelStory('Approaches')
export const Design = panelStory('Design')
export const EditDecision = railStory('EditDecision')
export const Working = panelStory('Working')
export const Stalled = panelStory('Stalled')
export const Comments = panelStory('Comments')

export const MockReview: Story = {
  args: { initial: 'MockReview' },
  play: async ({ canvas, userEvent }) => {
    const pick = await canvas.findByRole('button', { name: 'Pick position' })
    await userEvent.click(pick)
    const target = canvas.getByRole('button', { name: 'Select a position on this preview' })
    target.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() =>
      expect(canvas.getByRole('textbox', { name: 'Position (%)' })).toHaveValue('50,50')
    )
  }
}

export const SpecReview: Story = {
  args: { initial: 'SpecReview' },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Full spec for approval' })
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Sign off' }))
    await expect(canvas.getByText('Authorize the content shown in this workflow?')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }))
    await expect(canvas.getByRole('button', { name: 'Sign off' })).toBeEnabled()
  }
}

export const Handoff: Story = {
  args: { initial: 'Handoff' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('radio', { name: 'Here' })).toBeChecked()
    await expect(canvas.getByRole('button', { name: 'Start implementation' })).toBeEnabled()
  }
}

export const HandoffConfirmation: Story = {
  args: { initial: 'Handoff' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Start implementation' }))
    await expect(
      canvas.getByText('Allow this plugin to launch work with the approved document?')
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Confirm' }))
    await expect(canvas.getByRole('region', { name: 'Brainstorm complete' })).toBeVisible()
  }
}

export const Done: Story = {
  args: { initial: 'Done' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('The reading queue design is complete.')).toBeVisible()
  }
}

export const FinishWorkflow: Story = {
  args: { initial: 'Done' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Finish' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Confirm' }))
    await expect(canvas.queryByRole('button', { name: 'Exit workflow' })).not.toBeInTheDocument()
  }
}

export const Complete: Story = {
  args: { initial: 'Complete' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('region', { name: 'Brainstorm complete' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Exit workflow' })).not.toBeInTheDocument()
  }
}

export const Transcript = panelStory('Design')

export const ExitWorkflow: Story = {
  args: { initial: 'Design' },
  play: async ({ canvas, userEvent }) => {
    const transcript = canvas.getByRole('region', { name: 'Brainstorm' })
    await expect(transcript).toBeVisible()
    await userEvent.click(within(transcript).getByRole('button', { name: 'Exit workflow' }))
    await expect(transcript).not.toBeInTheDocument()
  }
}

export const SidePanelDraft = railStory('SidePanelDraft')

const captureReviewer = {
  pluginKey: 'storybook/resources',
  tabKey: 'plugin:storybook/resources/review',
  title: 'Save to Project Resources',
  projectScopes: ['storybook-reading-queue'],
  recordsFrom: []
}
const captureId = 'storybook-brainstorm-retention'
const offerRailCapture = fn<NonNullable<Window['api']['plugins']['offerCapture']>>(async () => ({
  captureId
}))
const captureEnvironment: ChatTurnEnv = {
  ...chatTurnEnvironment,
  capture: {
    reviewers: [captureReviewer],
    offerOf: (part, text, title) => ({
      title: title ?? '',
      source: { kind: 'chat', sessionId: chatTurnEnvironment.sessionId, part },
      text
    })
  }
}

function closeRailCapture() {
  const { request, close } = usePluginPanelDialogStore.getState()
  if (request?.captureId === captureId) {
    close(request.id)
  }
}

function installRailCapture() {
  offerRailCapture.mockClear()
  const restore = installStoryApi({
    plugins: { offerCapture: offerRailCapture, discardCapture: async () => {} }
  })
  return () => {
    closeRailCapture()
    restore()
  }
}

export const SidePanelCapture: Story = {
  args: { initial: 'SidePanel' },
  decorators: [
    (Story) => (
      <ScopedStory install={installRailCapture}>
        <ChatTurnEnvContext.Provider value={captureEnvironment}>
          <Story />
        </ChatTurnEnvContext.Provider>
      </ScopedStory>
    )
  ],
  play: async ({ canvas, canvasElement, userEvent }) => {
    const rail = await canvas.findByRole('complementary', { name: 'Brainstorm' })
    await expectPanel(canvasElement, 'sidePanel')
    await userEvent.click(within(rail).getByRole('button', { name: captureReviewer.title }))
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu')
    const decision = within(menu).getByRole('menuitem', { name: 'Retention · confirmed' })
    await expect(within(menu).getAllByRole('menuitem')).toHaveLength(1)
    await userEvent.click(decision)
    await waitFor(() =>
      expect(usePluginPanelDialogStore.getState().request?.captureId).toBe(captureId)
    )
    await expect(offerRailCapture).toHaveBeenCalledWith({
      pluginKey: captureReviewer.pluginKey,
      offer: {
        title: 'Retention · confirmed',
        source: {
          kind: 'chat',
          sessionId: chatTurnEnvironment.sessionId,
          part: { kind: 'card', id: expect.stringMatching(/:decision\.retention$/) }
        },
        text: `Retention · confirmed\nStorage\n${initialRetention}`
      }
    })
    closeRailCapture()
  }
}

export const SidePanel: Story = {
  args: { initial: 'SidePanel' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expectPanel(canvasElement, 'sidePanel')
    const rail = canvas.getByRole('complementary', { name: 'Brainstorm' })
    await userEvent.click(within(rail).getByRole('button', { name: 'Close' }))
    await expect(rail).not.toBeInTheDocument()
    const chip = canvas.getByRole('button', { name: /Design · Read-only/ })
    chip.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByRole('complementary', { name: 'Brainstorm' })).toBeVisible()
  }
}

export const Paused: Story = {
  args: { initial: 'Paused' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Resume' })).toBeEnabled()
  }
}

export const ResumeWorkflow: Story = {
  args: { initial: 'Paused' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Resume' }))
    await expect(canvas.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument()
    await expect(
      canvasElement.querySelector('iframe[data-workflow-panel="transcript"]')
    ).toBeInTheDocument()
  }
}

export const PendingAction: Story = {
  args: { initial: 'Pending' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Check pending action' })).toBeEnabled()
  }
}

export const ReconcilePendingAction: Story = {
  args: { initial: 'Pending' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Check pending action' }))
    await expect(await canvas.findByRole('button', { name: 'Start implementation' })).toBeEnabled()
  }
}

export const Unavailable: Story = {
  args: { initial: 'Unavailable' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('Workflow unavailable')
  }
}

const onDirtyChange = fn<(dirty: boolean) => void>()

function PreferenceSurface() {
  return (
    <ScopedStory install={installBrainstormCatalog}>
      <div className="mx-auto max-w-xl p-6">
        <WorkflowSettings onDirtyChange={onDirtyChange} />
      </div>
    </ScopedStory>
  )
}

export const Preference: Story = {
  render: () => <PreferenceSurface />,
  play: async ({ canvas, userEvent }) => {
    const instructions = await canvas.findByRole('textbox', { name: 'Brainstorm instructions' })
    await expect(instructions).toHaveValue(initialInstructions)
    await userEvent.clear(instructions)
    await userEvent.type(instructions, 'Review keyboard access first.')
    await expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
  }
}

const runLaunch = fn<(row: NewTabAgentMenuRow) => void>()
const launchRows = [
  { kind: 'chat', engine: 'codex', executionHostId: LOCAL_EXECUTION_HOST_ID }
] satisfies NewTabAgentMenuRow[]
const brainstormLaunchName = 'New brainstorm · Codex'

function installLauncher() {
  runLaunch.mockClear()
  return installBrainstormCatalog()
}

function LaunchSurface({ disabled = false }: { disabled?: boolean }) {
  return (
    <ScopedStory install={installLauncher}>
      <div className="flex items-center gap-3 p-6">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">New tab</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <NewWorkflowMenuItems rows={launchRows} disabled={disabled} runLaunch={runLaunch} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </ScopedStory>
  )
}

export const Launcher: Story = {
  render: () => <LaunchSurface />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'New tab' }))
    const body = within(canvasElement.ownerDocument.body)
    const menu = await body.findByRole('menu', { name: 'New tab' })
    const getRow = () => within(menu).getByRole('menuitem', { name: brainstormLaunchName })
    await waitFor(() => expect(getRow()).toBeVisible())
    getRow().focus()
    await userEvent.keyboard('{Enter}')
    await expect(runLaunch).toHaveBeenLastCalledWith({
      kind: 'chat',
      engine: 'codex',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      workflowCommand: 'brainstorm'
    })
    await waitFor(() => expect(menu).not.toBeInTheDocument())
  }
}

export const LauncherDisabled: Story = {
  render: () => <LaunchSurface disabled />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'New tab' }))
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu', {
      name: 'New tab'
    })
    const getRow = () => within(menu).getByRole('menuitem', { name: brainstormLaunchName })
    await waitFor(() => expect(getRow()).toBeVisible())
    await expect(getRow()).toHaveAttribute('aria-disabled', 'true')
  }
}

const workflows = [brainstormRoute.workflow]
const composerCommands = composerCommandsFor({ workflows })
const runComposerCommand = fn()

function SlashLauncherSurface() {
  const scope = `storybook:brainstorm:${useId()}`
  const [started, setStarted] = useState(false)
  useEffect(() => () => deleteNativeChatComposerDraft(scope), [scope])
  return (
    <div className="mx-auto max-w-2xl p-4">
      {started ? (
        <BrainstormFrame initial="Questions" workspace="git" />
      ) : (
        <Composer
          mode="chat"
          draftScopeKey={scope}
          agentLabel="Codex"
          commands={composerCommands}
          onRunCommand={runComposerCommand}
          onSubmit={(text) => {
            if (!workflowRequest(text, workflows)) {
              return false
            }
            setStarted(true)
            return true
          }}
        />
      )}
    </div>
  )
}

export const SlashLauncher: Story = {
  render: () => <SlashLauncherSurface />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole('textbox', { name: 'Message' }))
    await userEvent.keyboard('/brain')
    await expect(await canvas.findByRole('option', { name: /\/brainstorm/ })).toBeVisible()
    await userEvent.keyboard(`{Enter}${idea}{Enter}`)
    await expectPanel(canvasElement, 'transcript')
  }
}
