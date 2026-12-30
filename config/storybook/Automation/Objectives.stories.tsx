import { useCallback, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Button } from '@/components/ui/button'
import { ObjectiveDetailSection } from '@/fork-heimdall-objective/ObjectiveDetailSection'
import { ObjectiveEnrollmentSheet } from '@/fork-heimdall-objective/ObjectiveEnrollmentSheet'
import { ObjectivePlan } from '@/fork-heimdall-objective/ObjectivePlan'
import { ObjectiveRequirements } from '@/fork-heimdall-objective/ObjectiveRequirements'
import type { ObjectiveDetail as ObjectiveDetailModel } from '../../../src/shared/fork-heimdall-objective/detail-types'
import type { Repo } from '../../../src/shared/repo-types'
import {
  fixtureApi,
  installAutomationFixture,
  objective,
  observedAt,
  requirements,
  requirementsVerification,
  useAutomationFixture,
  watcher
} from './objective-data'

const meta = {
  title: 'Automation/Objectives',
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-3xl bg-background p-4 text-foreground">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>
type OwnerState = 'ready' | 'unsupported' | 'failure' | 'loading'

function ObjectivePreview({ state }: { state: OwnerState }): React.JSX.Element | null {
  const [row] = useState(() => watcher('objective'))
  const install = useCallback(() => {
    const api = fixtureApi(row)
    if (state === 'unsupported') {
      delete api.objectiveDetail
    } else if (state === 'failure') {
      api.objectiveDetail = async () => {
        throw new Error('Objective owner reply timed out.')
      }
    } else if (state === 'loading') {
      api.objectiveDetail = async () => new Promise<ObjectiveDetailModel>(() => {})
    }
    return installAutomationFixture(
      { heimdallFleet: { entries: [row], generatedAtMs: observedAt } },
      api
    )
  }, [row, state])
  const ready = useAutomationFixture(install)
  return ready ? <ObjectiveDetailSection row={row} ledger={null} /> : null
}

export const ObjectiveDetail: Story = {
  render: () => <ObjectivePreview state="ready" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('heading', { name: 'Contract' })).toBeVisible()
    await expect(canvas.getByText(objective.contract.objectiveText)).toBeVisible()
    await expect(canvas.getByText('Add the CSV serializer')).toBeVisible()
  }
}

export const LoadingObjectiveDetail: Story = {
  render: () => <ObjectivePreview state="loading" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Loading objective state…')).toBeVisible()
  }
}

export const ObjectiveDetailUnsupported: Story = {
  render: () => <ObjectivePreview state="unsupported" />,
  async play({ canvas }) {
    await expect(
      await canvas.findByText('Objective detail is not available from this host.')
    ).toBeVisible()
  }
}

export const ObjectiveDetailFailed: Story = {
  render: () => <ObjectivePreview state="failure" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Objective owner reply timed out.'
    )
  }
}

export const RequirementCoverage: Story = {
  render: () => <ObjectiveRequirements requirements={requirements} />,
  async play({ canvas }) {
    await expect(canvas.getByText('No task', { exact: true })).toBeVisible()
    await expect(canvas.getByText('CSV export includes column headers.')).toBeVisible()
    await expect(canvas.getByText(/1 of 2 planned/)).toBeVisible()
  }
}

export const RequirementVerification: Story = {
  render: () => (
    <ObjectiveRequirements
      requirements={{ ...requirements, verification: requirementsVerification }}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('1 of 2 planned · 1 of 2 verified')).toBeVisible()
    await expect(canvas.getByText(/it no longer covers the current files/)).toBeVisible()
  }
}

export const RequirementsAwaitingApproval: Story = {
  render: () => (
    <ObjectiveRequirements
      requirements={{
        ...requirements,
        status: 'awaiting-approval',
        approvedRevision: null,
        planRevision: null,
        sourceDigest: null,
        uncoveredIds: [],
        requirements: [],
        pending: {
          proposalId: 'atlas-brief-proposal',
          baseRevision: 0,
          reason: 'Initial brief',
          summary: 'Capture CSV and JSON compatibility.',
          changes: [],
          reducedIds: [],
          uncaptured: []
        }
      }}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'Waiting for approval of the first requirements.'
    )
  }
}

export const RequirementsUnsupported: Story = {
  render: () => (
    <ObjectiveRequirements
      requirements={{
        ...requirements,
        version: 2,
        status: 'unsupported',
        unsupportedReason: 'contract-version',
        approvedRevision: null,
        planRevision: null,
        sourceDigest: null,
        uncoveredIds: [],
        requirements: []
      }}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('coverage isn’t checked')
  }
}

export const PlanRevisions: Story = {
  render: () => <ObjectivePlan detail={objective} />,
  async play({ canvas, userEvent }) {
    const latest = canvas.getByRole('tab', { name: /Revision 2/ })
    await expect(latest).toHaveAttribute('aria-selected', 'true')
    await expect(canvas.getByText('Add the CSV serializer')).toBeVisible()
    latest.focus()
    await userEvent.keyboard('{ArrowRight}')
    await expect(await canvas.findByText('No plan nodes in this revision.')).toBeVisible()
    await expect(canvas.getByRole('tab', { name: /Revision 1/ })).toHaveAttribute(
      'aria-selected',
      'true'
    )
  }
}

export const ApprovedPlan: Story = {
  render: () => (
    <ObjectivePlan
      detail={{
        ...objective,
        revisions: objective.revisions.map((revision) =>
          revision.number === 2
            ? { ...revision, status: 'approved', approvedAtMs: observedAt }
            : revision
        )
      }}
    />
  ),
  async play({ canvas, userEvent }) {
    const plan = canvas.getByRole('button', { name: 'Plan' })
    await expect(plan).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(plan)
    await expect(canvas.getByText('Add the CSV serializer')).toBeVisible()
  }
}

export const EmptyPlan: Story = {
  render: () => <ObjectivePlan detail={{ ...objective, revisions: [], nodes: [] }} />,
  async play({ canvas }) {
    await expect(canvas.getByText('No plan revision yet.')).toBeVisible()
  }
}

const folder: Repo = {
  id: 'atlas-notes',
  kind: 'folder',
  displayName: 'Atlas release notes',
  path: '/projects/atlas/release-notes',
  addedAt: observedAt,
  badgeColor: '#6b7280'
}

function EnrollmentPreview({
  mode
}: {
  mode: 'available' | 'empty' | 'retry'
}): React.JSX.Element | null {
  const [open, setOpen] = useState(true)
  const [session, setSession] = useState(0)
  const install = useCallback(() => {
    const row = watcher('objective')
    const api = fixtureApi(row)
    let attempts = 0
    api.enroll = async (input) => {
      if (input.repoId !== folder.id || input.kind !== 'objective') {
        throw new Error('Only the Atlas folder objective is available in this preview.')
      }
      attempts += 1
      if (mode === 'retry' && attempts === 1) {
        throw new Error('The objective owner did not acknowledge enrollment. Try again.')
      }
      return { status: 'enrolled', entry: row.entry }
    }
    return installAutomationFixture(
      {
        repos: mode === 'empty' ? [] : [folder],
        worktreesByRepo: {},
        folderWorkspaces: [],
        fetchAllWorktrees: async () => {},
        hydrateHeimdallFleet: async () => {}
      },
      api
    )
  }, [mode])
  const ready = useAutomationFixture(install)
  return ready ? (
    <>
      <Button
        type="button"
        onClick={() => {
          // External opening bypasses the sheet's onOpenChange reset. The retry
          // story keeps the mounted sheet to verify that successful enrollment resets it.
          if (mode === 'available') {
            setSession((current) => current + 1)
          }
          setOpen(true)
        }}
      >
        New objective
      </Button>
      <ObjectiveEnrollmentSheet key={session} open={open} onOpenChange={setOpen} />
    </>
  ) : null
}

export const Enrollment: Story = {
  render: () => <EnrollmentPreview mode="available" />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const sheet = await body.findByRole('dialog', { name: 'New objective' })
    const dialog = within(sheet)
    await waitFor(() => expect(sheet).toBeVisible())
    await expect(dialog.getByRole('textbox', { name: 'Objective' })).toHaveValue('')
    await userEvent.click(dialog.getByRole('button', { name: 'Start objective' }))
    await expect(dialog.getByRole('alert')).toHaveTextContent('Enter an objective.')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    await userEvent.click(body.getByRole('button', { name: 'New objective' }))
    await waitFor(async () => {
      const reopened = body.getByRole('dialog', { name: 'New objective' })
      await expect(reopened).toBeVisible()
      await expect(within(reopened).queryByRole('alert')).not.toBeInTheDocument()
    })
  }
}

export const NoEligibleWorkspace: Story = {
  render: () => <EnrollmentPreview mode="empty" />,
  async play({ canvasElement }) {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'New objective' })
    )
    await waitFor(() =>
      expect(dialog.getByText('No eligible workspace is available.')).toBeVisible()
    )
  }
}

export const EnrollmentRetry: Story = {
  render: () => <EnrollmentPreview mode="retry" />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const sheet = await body.findByRole('dialog', { name: 'New objective' })
    const dialog = within(sheet)
    await waitFor(() => expect(sheet).toBeVisible())
    await userEvent.click(dialog.getByRole('combobox', { name: 'Workspace' }))
    await userEvent.click(await body.findByRole('option', { name: /Atlas release notes/ }))
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Objective' }),
      'Write the release notes for CSV export.'
    )
    const start = dialog.getByRole('button', { name: 'Start objective' })
    await userEvent.click(start)
    await expect(await dialog.findByRole('alert')).toHaveTextContent('Try again.')
    await userEvent.click(start)
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    await userEvent.click(body.getByRole('button', { name: 'New objective' }))
    const reopened = await body.findByRole('dialog', { name: 'New objective' })
    await waitFor(() => expect(reopened).toBeVisible())
    await expect(within(reopened).getByRole('textbox', { name: 'Objective' })).toHaveValue('')
  }
}
