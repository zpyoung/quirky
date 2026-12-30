import type { Meta, StoryObj } from '@storybook/react-vite'
import { useLayoutEffect, useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import {
  AutomationEditorDialog,
  type AutomationDraft
} from '@/components/automations/AutomationEditorDialog'
import { buildAutomationEditDraft } from '@/components/automations/automation-edit-draft'
import { resolveAutomationCreateDestination } from '@/components/automations/automation-create-destination'
import type { AutomationTemplate } from '@/components/automations/automation-templates'
import QuirkyYamlTrustDialog from '@/components/sidebar/QuirkyYamlTrustDialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { isValidAutomationSchedule } from '../../../src/shared/automation-schedule-parsing'
import type { Automation } from '../../../src/shared/automations-types'
import {
  applyTemplate,
  automationHostCatalog,
  automationProjects,
  makeDraft,
  noop,
  setupCommand,
  storyAutomation
} from './automation-data'

type Mode =
  | 'create'
  | 'edit'
  | 'cron'
  | 'invalid'
  | 'saving'
  | 'no-projects'
  | 'precheck'
  | 'setup'
  | 'approval'
  | 'changed-approval'

function SetupApprovalDialog({ changed }: { changed: boolean }) {
  useLayoutEffect(() => {
    const { activeModal, modalData, closeModal } = useAppStore.getState()
    useAppStore.setState({
      activeModal: 'confirm-quirky-yaml-hooks',
      modalData: {
        repoName: 'quirky',
        scriptKind: 'setup',
        scriptContent: setupCommand,
        automationSetup: true,
        reviewOnly: true,
        previouslyApproved: changed
      },
      closeModal: () => useAppStore.setState({ activeModal: 'none', modalData: {} })
    })
    return () => useAppStore.setState({ activeModal, modalData, closeModal })
  }, [changed])
  return <QuirkyYamlTrustDialog />
}

export function AutomationEditorScenario({
  mode,
  template,
  record,
  onDismiss,
  onSave
}: {
  mode: Mode
  template?: AutomationTemplate
  record?: Automation
  onDismiss?: () => void
  onSave?: (draft: AutomationDraft) => void
}) {
  const [{ repoMap, repos, worktrees }] = useState(automationProjects)
  const [{ entries }] = useState(() => automationHostCatalog([]))
  const [hostKey, setHostKey] = useState(
    () => entries.find((entry) => entry.kind === 'self')?.stableKey
  )
  const destination = {
    entries,
    resolution: resolveAutomationCreateDestination(
      entries.find((entry) => entry.stableKey === hostKey)
    ),
    projects: mode === 'no-projects' ? [] : repos,
    onSelect: setHostKey
  }
  const isEditing =
    mode === 'edit' ||
    mode === 'cron' ||
    mode === 'invalid' ||
    mode === 'saving' ||
    mode === 'precheck'
  const initialDraft = (): AutomationDraft => {
    if (template) {
      return applyTemplate(makeDraft(), template)
    }
    if (mode === 'invalid' || mode === 'cron') {
      return {
        ...buildAutomationEditDraft(storyAutomation()),
        preset: 'custom',
        customSchedule: mode === 'invalid' ? 'every morning' : '13 8,15 * * 1-5'
      }
    }
    if (isEditing || mode === 'setup') {
      return buildAutomationEditDraft(record ?? storyAutomation())
    }
    return makeDraft(mode === 'no-projects' ? { projectId: '' } : undefined)
  }
  const [draft, setDraft] = useState(initialDraft)
  const [open, setOpen] = useState(true)
  const [approval, setApproval] = useState(false)
  const close = (): void => {
    setOpen(false)
    onDismiss?.()
  }
  if (mode === 'approval' || mode === 'changed-approval' || approval) {
    return <SetupApprovalDialog changed={mode === 'changed-approval'} />
  }
  return (
    <>
      {!open && !onDismiss ? (
        <Button
          className="m-4"
          onClick={() => {
            setDraft(initialDraft())
            setOpen(true)
          }}
        >
          {isEditing ? 'Edit automation' : 'New Automation'}
        </Button>
      ) : null}
      <AutomationEditorDialog
        open={open}
        isEditing={isEditing}
        isSaving={mode === 'saving'}
        canSave={Boolean(
          destination.resolution.status === 'ready' &&
          draft.name.trim() &&
          draft.prompt.trim() &&
          draft.projectId &&
          (draft.preset !== 'custom' || isValidAutomationSchedule(draft.customSchedule))
        )}
        launchOverridesGate="supported"
        repos={destination.projects}
        createDestination={isEditing ? undefined : destination}
        editDestination={isEditing ? destination : undefined}
        projectHostSetups={[]}
        automationYamlHooksByRepoKey={
          mode === 'setup' ? { [draft.projectId]: { scripts: { setup: setupCommand } } } : {}
        }
        getAutomationHooksCacheKey={(repoId) => repoId}
        repoMap={repoMap}
        worktrees={worktrees}
        settings={null}
        draft={draft}
        onProjectChange={(projectId) => setDraft((current) => ({ ...current, projectId }))}
        allowAddProject={false}
        onOpenChange={(next) => (next ? setOpen(true) : close())}
        onDraftChange={setDraft}
        onSetupDecisionTouched={noop}
        onApplyTemplate={(next) => setDraft((current) => applyTemplate(current, next))}
        onSave={() => {
          if (mode === 'setup' && draft.setupDecision === 'run') {
            setApproval(true)
          } else {
            onSave?.(draft)
            close()
          }
        }}
      />
    </>
  )
}

const meta = {
  title: 'Automation/Editor',
  component: AutomationEditorScenario,
  excludeStories: ['AutomationEditorScenario'],
  args: { mode: 'create' },
  parameters: { layout: 'fullscreen' }
} satisfies Meta<typeof AutomationEditorScenario>

export default meta
type Story = StoryObj<typeof meta>

export const Create: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Create automation' })
    await expect(within(dialog).getByRole('button', { name: 'Create' })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use template' }))
    const template = await waitFor(async () => {
      const button = body.getByRole('button', { name: /^Release prep Release readiness\b/i })
      await expect(button).toBeVisible()
      return button
    })
    await userEvent.click(template)
    await expect(within(dialog).getByRole('textbox', { name: 'Automation name' })).toHaveValue(
      'Release readiness review'
    )
    await expect(within(dialog).getByRole('combobox', { name: 'Cadence' })).toHaveTextContent(
      'Weekly'
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await userEvent.click(canvas.getByRole('button', { name: 'New Automation' }))
    await expect(await body.findByRole('textbox', { name: 'Automation name' })).toHaveValue('')
  }
}

export const EditSchedule: Story = {
  args: { mode: 'edit' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const cadence = await body.findByRole('combobox', { name: 'Cadence' })
    await userEvent.click(cadence)
    const listbox = await body.findByRole('listbox')
    const weekly = await waitFor(async () => {
      const option = within(listbox).getByRole('option', { name: 'Weekly' })
      await expect(option).toBeVisible()
      return option
    })
    await userEvent.click(weekly)
    await waitFor(() => expect(listbox).not.toBeInTheDocument())
    await expect(cadence).toHaveTextContent('Weekly')
    await expect(await body.findByRole('button', { name: 'Save Changes' })).toBeEnabled()
  }
}

export const SchedulePreview: Story = {
  args: { mode: 'cron' },
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    const input = await body.findByPlaceholderText('0 9 * * 1-5')
    await expect(input).toHaveValue('13 8,15 * * 1-5')
    await expect(input).toHaveAccessibleDescription('Valid custom cron')
    await expect(body.getByRole('button', { name: 'Save Changes' })).toBeEnabled()
  }
}

export const InvalidSchedule: Story = {
  args: { mode: 'invalid' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const input = await body.findByPlaceholderText('0 9 * * 1-5')
    const save = body.getByRole('button', { name: 'Save Changes' })
    await expect(input).toBeInvalid()
    await expect(save).toBeDisabled()
    await userEvent.clear(input)
    await userEvent.type(input, '0 9 * * 1-5')
    await expect(input).toBeValid()
    await expect(save).toBeEnabled()
  }
}

export const Saving: Story = {
  args: { mode: 'saving' },
  async play({ canvasElement }) {
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('button', { name: 'Save Changes' })
    ).toBeDisabled()
  }
}

export const NoProjects: Story = {
  args: { mode: 'no-projects' },
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByRole('button', { name: 'Create' })).toBeDisabled()
    await waitFor(() => expect(body.getByText(/No projects are set up on/)).toBeVisible())
  }
}

export const Precheck: Story = {
  args: { mode: 'precheck' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByPlaceholderText(/gh pr list/)).toHaveValue('test -f package.json')
    const timeout = body.getByRole('combobox', { name: 'Timeout' })
    await userEvent.click(timeout)
    await userEvent.click(await body.findByRole('option', { name: '30 sec' }))
    await expect(timeout).toHaveTextContent('30 sec')
  }
}

export const SetupDecision: Story = {
  args: { mode: 'setup' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(await body.findByRole('button', { name: 'Advanced' }))
    const choice = body.getByRole('checkbox', { name: 'Run setup for each new workspace' })
    await expect(choice).not.toBeChecked()
    const label = body.getByText('Run setup for each new workspace')
    await waitFor(() => expect(label).toBeVisible())
    await userEvent.click(label)
    await expect(choice).toBeChecked()
    await userEvent.click(body.getByRole('button', { name: 'Create' }))
    await waitFor(() =>
      expect(body.getByRole('dialog', { name: 'Run setup script from quirky?' })).toBeVisible()
    )
  }
}

export const SetupApproval: Story = {
  args: { mode: 'approval' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Run setup script from quirky?' })
    await waitFor(() => expect(within(dialog).getByText(setupCommand)).toBeVisible())
    await expect(dialog).toHaveAccessibleDescription(/Nothing runs now/)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const ChangedSetupApproval: Story = {
  args: { mode: 'changed-approval' },
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', {
      name: "quirky's setup script changed — run the new version?"
    })
    await waitFor(() => expect(within(dialog).getByText(setupCommand)).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}
