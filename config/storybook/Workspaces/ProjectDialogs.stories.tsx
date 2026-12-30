import { useCallback, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import NonGitFolderDialog from '@/components/sidebar/NonGitFolderDialog'
import { PreservedBranchBatchReviewDialog } from '@/components/sidebar/PreservedBranchBatchReviewDialog'
import type { PreservedBranchCleanup } from '@/lib/preserved-branch-cleanup'
import { useAppStore, type AppState } from '@/store'
import { composeWorktreeId } from '../../../src/shared/worktree/id'
import {
  folderProject,
  gitProject,
  seedWorkspaceStore,
  useWorkspaceFixture
} from './workspace-data'

const keptBranches: readonly PreservedBranchCleanup[] = [
  {
    worktreeId: composeWorktreeId(gitProject.id, '/worktrees/preview-cards'),
    branchName: 'feature/preview-cards',
    expectedHead: '73e114d39c6e86db8139069c683f90485dacc613'
  },
  {
    worktreeId: composeWorktreeId(gitProject.id, '/worktrees/search-filters'),
    branchName: 'feature/search-filters',
    expectedHead: '02c7c77e41aff7727148c7a838934b2af561cf1d'
  },
  {
    worktreeId: composeWorktreeId(gitProject.id, '/worktrees/old-notes'),
    branchName: 'feature/old-notes'
  }
]

function PreservedBranchReviewScene() {
  const [open, setOpen] = useState(true)
  const [branches, setBranches] = useState(keptBranches)
  const [deletedNames, setDeletedNames] = useState<string[]>([])
  const install = useCallback(() => seedWorkspaceStore(['repos'], { repos: [gitProject] }), [])
  const ready = useWorkspaceFixture(install)
  if (!ready) {
    return null
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Review kept branches
      </button>
      {deletedNames.length > 0 && (
        <p role="status">Deleted in this example: {deletedNames.join(', ')}</p>
      )}
      {open && (
        <PreservedBranchBatchReviewDialog
          open={open}
          branches={branches}
          onOpenChange={setOpen}
          onForceDelete={(selected) => {
            setBranches((current) =>
              current.filter((branch) => !selected.some((entry) => entry === branch))
            )
            setDeletedNames((current) => [
              ...current,
              ...selected.map((branch) => branch.branchName)
            ])
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

const folderModal = 'confirm-non-git-folder'
const folderModalData = { folderPath: folderProject.path, displayName: folderProject.displayName }

function NonGitFolderScene() {
  const [added, setAdded] = useState<typeof folderProject | null>(null)
  const install = useCallback(() => {
    const addNonGitFolder: AppState['addNonGitFolder'] = async (path, options) => {
      const project = {
        ...folderProject,
        path,
        displayName: options?.displayName ?? folderProject.displayName
      }
      setAdded(project)
      return project
    }
    return seedWorkspaceStore(['activeModal', 'modalData', 'addNonGitFolder'], {
      activeModal: folderModal,
      modalData: folderModalData,
      addNonGitFolder
    })
  }, [])
  const ready = useWorkspaceFixture(install)
  if (!ready) {
    return null
  }

  return (
    <>
      <button
        type="button"
        onClick={() => useAppStore.getState().openModal(folderModal, folderModalData)}
      >
        Review folder
      </button>
      {added && (
        <p role="status">
          Opened {added.displayName} as a folder: {added.path}
        </p>
      )}
      <NonGitFolderDialog />
    </>
  )
}

const meta = { title: 'Workspaces/Project Dialogs' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const PreservedBranchBatchReview: Story = {
  render: () => <PreservedBranchReviewScene />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const findReview = () => page.findByRole('dialog', { name: 'Review kept branches' })
    const review = within(await findReview())
    await waitFor(() => expect(review.getByText('2 of 2 selected')).toBeVisible())
    await expect(review.getByRole('checkbox', { name: /feature\/old-notes/ })).toBeDisabled()
    await expect(review.getByText('Head unavailable')).toBeVisible()

    await userEvent.click(review.getByRole('checkbox', { name: 'Select all' }))
    await expect(review.getByText('0 of 2 selected')).toBeVisible()
    await expect(review.getByRole('button', { name: 'Force Delete 0 Branches' })).toBeDisabled()
    await userEvent.click(review.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(page.queryByRole('dialog')).not.toBeInTheDocument())
    await expect(page.queryByRole('status')).not.toBeInTheDocument()

    await userEvent.click(page.getByRole('button', { name: 'Review kept branches' }))
    const reopened = within(await findReview())
    await waitFor(() => expect(reopened.getByText('2 of 2 selected')).toBeVisible())
    await userEvent.click(reopened.getByRole('checkbox', { name: /feature\/search-filters/ }))
    await expect(reopened.getByText('1 of 2 selected')).toBeVisible()
    await userEvent.click(reopened.getByRole('button', { name: /^Force Delete 1 Branch/ }))
    await waitFor(() => expect(page.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(page.getByRole('status')).toHaveTextContent(
        'Deleted in this example: feature/preview-cards'
      )
    )
  }
}

export const NonGitFolder: Story = {
  render: () => <NonGitFolderScene />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const findFolder = () => page.findByRole('dialog', { name: 'Open as Folder' })
    const folder = within(await findFolder())
    await waitFor(() => expect(folder.getByText(folderProject.path)).toBeVisible())
    await expect(folder.getByText('This path was checked locally.')).toBeVisible()
    await expect(folder.getByText(/Git-based features won't be available/)).toBeVisible()

    await userEvent.click(folder.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(page.queryByRole('dialog')).not.toBeInTheDocument())
    await expect(page.queryByRole('status')).not.toBeInTheDocument()

    await userEvent.click(page.getByRole('button', { name: 'Review folder' }))
    const reopened = within(await findFolder())
    const openFolder = reopened.getByRole('button', { name: 'Open as Folder' })
    await waitFor(() => expect(openFolder).toBeVisible())
    await userEvent.click(openFolder)
    await waitFor(() => expect(page.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(page.getByRole('status')).toHaveTextContent(
        `Opened ${folderProject.displayName} as a folder: ${folderProject.path}`
      )
    )
  }
}
