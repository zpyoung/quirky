import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { ContextualTourOverlay } from '@/components/contextual-tours/ContextualTourOverlay'
import { hasContextualTourTarget } from '@/components/contextual-tours/contextual-tour-gate'
import { FeatureWallSetupChecklist } from '@/components/feature-wall/FeatureWallSetupChecklist'
import { getFeatureWallSetupProgress } from '@/components/feature-wall/feature-wall-setup-progress'
import WorkspaceKanbanDrawer from '@/components/sidebar/WorkspaceKanbanDrawer'
import { useAppStore } from '@/store'
import {
  FEATURE_WALL_SETUP_STEPS,
  type FeatureWallSetupStepId
} from '../../../src/shared/feature-wall-setup-steps'
import { getContextualTour } from '../../../src/shared/contextual-tours'
import type { DeveloperPermissionStatus } from '../../../src/shared/developer-permissions-types'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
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
  surface: 'checklist' | 'board-tour'
  step: FeatureWallSetupStepId | null
  permission: DeveloperPermissionStatus
  completed: boolean
  layout: 'modal' | 'embedded'
  tourStep: number
}

function ChecklistExample({ args, theme }: { args: Args; theme: GlobalSettings['theme'] }) {
  const [stepId, selectStep] = useState(args.step)
  const [orchestrationSkillInstalled, setOrchestrationSkillInstalled] = useState(false)
  const [browserUseSkillInstalled, setBrowserUseSkillInstalled] = useState(false)
  const settings = useAppStore((s) => s.settings)
  const ready = useSetupSession(() => {
    let permission = args.permission
    const initialSettings = setupSettings(theme)
    return {
      prepare: macUserAgent,
      store: {
        settings: {
          ...initialSettings,
          notifications: {
            ...initialSettings.notifications,
            enabled: args.completed,
            agentTaskComplete: args.completed
          }
        },
        openModal: () => {},
        updateSettings: updateSetupSettings,
        refreshPreflightStatus: async () => {},
        checkJiraConnection: async () => {},
        checkLinearConnection: async () => {},
        preflightStatus: githubStatus(false),
        preflightStatusChecked: true
      },
      api: {
        developerPermissions: {
          getStatus: async () => [{ id: 'full-disk-access', status: permission }],
          request: async ({ id }) => {
            permission = 'granted'
            return { id, status: permission, openedSystemSettings: false }
          }
        },
        notifications: notificationBridge(),
        shell: setupShell
      }
    }
  })
  if (!ready) {
    return null
  }
  const progress = getFeatureWallSetupProgress({
    settings,
    featureInteractions: {},
    hasConnectedTaskSource: false,
    browserUseSkillInstalled,
    computerUseSkillInstalled: false,
    computerUsePermissionsReady: false,
    orchestrationSkillInstalled,
    gitRepoCount: args.completed ? 2 : 0,
    worktreesByRepo: {},
    hasSetupScript: false
  })
  return (
    <div className="h-dvh min-h-[42rem] p-8">
      <FeatureWallSetupChecklist
        activeStep={FEATURE_WALL_SETUP_STEPS.find(({ id }) => id === stepId) ?? null}
        progress={progress}
        onSelectStep={selectStep}
        onOrchestrationSkillInstalledChange={setOrchestrationSkillInstalled}
        onBrowserUseSkillInstalledChange={setBrowserUseSkillInstalled}
        layout={args.layout}
      />
    </div>
  )
}

function BoardTourExample({ tourStep }: { tourStep: number }) {
  const [open, setOpen] = useState(true)
  const [targetsReady, setTargetsReady] = useState(false)
  const ready = useSetupSession(() => ({
    store: {
      activeModal: 'none',
      persistedUIReady: false,
      activeContextualTourId: 'workspace-board',
      activeContextualTourStepIndex: tourStep,
      activeContextualTourSource: null,
      activeContextualTourSourceDetached: false,
      activeContextualTourWasFeaturePreviouslyInteracted: false,
      activeContextualTourSuppressed: false,
      lastCompletedContextualTourId: null,
      contextualToursOnboardingVisible: false,
      contextualToursBlockingSurfaceVisible: false,
      markContextualToursSeen: () => {},
      sidebarOpen: false
    }
  }))
  useEffect(() => {
    if (!ready || !open || targetsReady) {
      return
    }
    const { steps } = getContextualTour('workspace-board')
    // The drawer's portal can commit after this story. The real overlay cancels
    // a tour if it mounts before any target can be measured.
    const checkTargets = (): void => {
      if (steps.every(({ targetSelector }) => hasContextualTourTarget(targetSelector))) {
        setTargetsReady(true)
      } else {
        frame = requestAnimationFrame(checkTargets)
      }
    }
    let frame = requestAnimationFrame(checkTargets)
    return () => cancelAnimationFrame(frame)
  }, [ready, open, targetsReady])

  return ready ? (
    <>
      <WorkspaceKanbanDrawer
        open={open}
        onOpenChange={setOpen}
        onMenuOpenChange={() => {}}
        statusBarVisible={false}
        dragPreview={false}
        preserveOpenForMenu={false}
      />
      {targetsReady && <ContextualTourOverlay />}
    </>
  ) : null
}

const meta: Meta<Args> = {
  title: 'Setup/Guides',
  args: {
    surface: 'checklist',
    step: 'add-two-repos',
    permission: 'denied',
    completed: false,
    layout: 'embedded',
    tourStep: 0
  },
  render: (args, { globals, id }) => {
    const { theme } = storyEnvironment(globals)
    const key = `${id}:${theme}:${JSON.stringify(args)}`
    return args.surface === 'board-tour' ? (
      <BoardTourExample key={key} tourStep={args.tourStep} />
    ) : (
      <ChecklistExample key={key} args={args} theme={theme} />
    )
  }
}
export default meta
type Story = StoryObj<Args>

export const SetupChecklist: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Start work in multiple repos' })
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /Turn on notifications/ }))
    await expect(
      await canvas.findByRole('heading', { name: 'Turn on notifications' })
    ).toBeVisible()
    await expect(canvas.getByRole('button', { name: /Turn on notifications/ })).toHaveAttribute(
      'aria-current',
      'step'
    )
  }
}

export const SetupChecklistInProgress: Story = {
  args: { completed: true, step: 'notifications', layout: 'modal' },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Turn on notifications' })
    ).toBeVisible()
    await expect(canvas.getByText('Done', { exact: true })).toBeVisible()
  }
}

export const NoSetupStepSelected: Story = {
  args: { step: null },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Milestones' })).toBeVisible()
    await expect(canvas.queryByRole('heading', { level: 3 })).not.toBeInTheDocument()
  }
}

export const FullDiskAccessRecommended: Story = {
  play: async ({ canvas, userEvent }) => {
    const request = await canvas.findByRole('button', { name: 'Open Full Disk Access' })
    await expect(request).toBeVisible()
    await userEvent.click(request)
    await waitFor(() => expect(request).not.toBeInTheDocument())
  }
}

export const FullDiskAccessGranted: Story = {
  args: { permission: 'granted' },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Start work in multiple repos' })
    ).toBeVisible()
    await expect(
      canvas.queryByRole('button', { name: 'Open Full Disk Access' })
    ).not.toBeInTheDocument()
  }
}

async function findVisibleTourHeading(canvasElement: HTMLElement, name: string) {
  const body = within(canvasElement.ownerDocument.body)
  return waitFor(async () => {
    const heading = body.getByRole('heading', { name })
    await expect(heading).toBeVisible()
    return heading
  })
}

export const ContextualTour: Story = {
  args: { surface: 'board-tour' },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    await findVisibleTourHeading(canvasElement, 'Plan work on the board')
    await userEvent.click(body.getByRole('button', { name: 'Next' }))
    await findVisibleTourHeading(canvasElement, 'Move work through lanes')
    await userEvent.click(body.getByRole('button', { name: 'Back' }))
    await findVisibleTourHeading(canvasElement, 'Plan work on the board')
  }
}

export const ContextualTourFinalStep: Story = {
  args: { surface: 'board-tour', tourStep: 1 },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const heading = await findVisibleTourHeading(canvasElement, 'Move work through lanes')
    await userEvent.click(body.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(heading).not.toBeInTheDocument())
  }
}
