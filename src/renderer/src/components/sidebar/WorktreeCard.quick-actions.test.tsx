import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeCardProps } from './worktree-card-model'
import {
  COMPACT_NEW_CARDS,
  cardStore,
  cardView,
  makeRepo,
  renderCard,
  resetCardFixture
} from './worktree-card-fixture'

const META_ROW = 'data-worktree-card-meta-row=""'
const DELETE_BUTTON = 'aria-label="Delete workspace"'
const SLEEP_BUTTON = 'aria-label="Sleep workspace"'
const quickAction: Partial<Worktree> = {
  id: 'repo-1::/repo/worktrees/quick-action',
  path: '/repo/worktrees/quick-action',
  displayName: 'Quick action',
  branch: 'quick-action',
  isUnread: true
}
const quickActionId = 'repo-1::/repo/worktrees/quick-action'
const folderWorkspace = { id: 'folder:folder-1', displayName: 'Docs folder', branch: '' }
const primary = { displayName: 'main', branch: 'main', isMainWorktree: true }
const RENAME_ERROR = 'model could not name this'

function renderQuick(
  overrides: Partial<Worktree> = {},
  props: Partial<WorktreeCardProps> = {}
): string {
  return renderCard({ ...quickAction, ...overrides }, props)
}

function branchMetadataLabelTag(markup: string): string {
  const labelTag = markup
    .match(/<span[^>]*>quick-action<\/span>/g)
    ?.find((tag) => tag.includes('text-[11px]'))

  expect(labelTag).toBeDefined()
  return labelTag ?? ''
}

function giveLiveActivity(): void {
  cardStore.tabsByWorktree = { [quickActionId]: [{ id: 'tab-1' }] }
  cardStore.ptyIdsByTabId = { 'tab-1': ['pty-1'] }
}

describe('WorktreeCard quick actions', () => {
  beforeEach(() => {
    resetCardFixture()
  })

  it('marks the unread toggle as a workspace-board-preserving action', () => {
    const markup = renderQuick()

    expect(markup).toContain('aria-label="Mark as read"')
    expect(markup).toContain('data-workspace-board-preserve-open=""')
  })

  it('renders repo identity in the detailed metadata row', () => {
    const markup = renderQuick()

    expect(markup).not.toContain('aria-label="Project quirky"')
    expect(markup).toContain('>quirky</span>')
    expect(markup).toContain(META_ROW)
  })

  it('can render the current workspace with a secondary active surface', () => {
    const markup = renderQuick({}, { isActive: true, activeSurfaceVariant: 'secondary' })

    expect(markup).toContain('data-worktree-card-active="secondary"')
    expect(markup).not.toContain('bg-black/[0.08]')
    expect(markup).not.toContain('dark:bg-white/[0.10]')
    expect(markup).not.toContain('bg-sidebar-accent/45')
    expect(markup).not.toContain('border-sidebar-ring/25')
    expect(markup).not.toContain('ring-sidebar-ring/15')
  })

  it('marks the primary active workspace for token-driven selected styling', () => {
    const markup = renderQuick({}, { isActive: true })

    expect(markup).toContain('data-worktree-card-active="primary"')
    expect(markup).toContain('data-worktree-card-surface="true"')
    expect(markup).not.toContain('bg-black/[0.08]')
    expect(markup).not.toContain('dark:bg-white/[0.10]')
    expect(markup).not.toContain('border-black/[0.015]')
  })

  it('marks multi-selected workspaces for the shared selected style, except the active one', () => {
    const selected = renderQuick({}, { isMultiSelected: true })
    const activeSelected = renderQuick({}, { isActive: true, isMultiSelected: true })

    expect(selected).toContain('data-worktree-card-selected="true"')
    expect(activeSelected).not.toContain('data-worktree-card-selected')
  })

  it.each([
    {
      workspace: 'folder directory',
      overrides: { displayName: 'Docs folder', branch: '' },
      props: { repo: makeRepo({ kind: 'folder' }) }
    },
    {
      workspace: 'synthetic folder workspace directory',
      overrides: folderWorkspace,
      props: { repo: undefined }
    }
  ])(
    'renders $workspace name in the detailed metadata row without a Folder badge',
    ({ overrides, props }) => {
      const markup = renderQuick(overrides, props)

      expect(markup).toContain('Docs folder')
      expect(markup).not.toContain('>Folder</span>')
      expect(markup).toContain('>quick-action</span>')
      expect(markup).toContain(META_ROW)
    }
  )

  it('does not render a branch icon for synthetic folder workspace path identity', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'branch']
    cardStore.projectGroups = [{ id: 'project-group-1' }]

    const markup = renderQuick(folderWorkspace, { repo: undefined })

    expect(markup).toContain('/repo/worktrees/quick-action')
    expect(markup).not.toContain('lucide-git-branch')
  })

  it('does not render a pending first-agent rename title badge', () => {
    const markup = renderQuick({ pendingFirstAgentMessageRename: true })

    expect(markup).not.toMatch(/Will be renamed from first agent message|rename pending/)
    expect(markup).not.toContain(
      'aria-label="This worktree will be renamed from the first agent message"'
    )
    expect(markup).not.toContain('rename pending')
    expect(markup).not.toContain('This worktree will be renamed from the first agent message')
  })

  it.each([
    { when: '', pending: undefined },
    { when: ' when rename is also pending', pending: true }
  ])('renders the failed first-agent rename title badge$when', ({ pending }) => {
    const markup = renderQuick({
      firstAgentMessageRenameError: RENAME_ERROR,
      pendingFirstAgentMessageRename: pending
    })

    expect(markup).toContain('aria-label="Auto-rename failed: view error"')
    expect(markup).toContain('rename failed')
    expect(markup).not.toContain('rename pending')
  })

  it('renders the migrated branch metadata row when branch is enabled', () => {
    cardStore.worktreeCardProperties = ['branch']

    const markup = renderQuick({ displayName: 'quick-action' }, { hideRepoBadge: true })

    expect(markup).toContain('quick-action')
    const branchLabelTag = branchMetadataLabelTag(markup)
    expect(branchLabelTag).toContain('truncate')
    expect(branchLabelTag).toContain('text-[11px]')
    expect(branchLabelTag).toContain('text-muted-foreground')
    expect(branchLabelTag).toContain('leading-none')
    expect(markup).toContain(META_ROW)
    expect(markup).toContain('tabindex="0"')
  })

  it('renders detached HEAD identity in detailed card metadata', () => {
    cardStore.worktreeCardProperties = []

    const markup = renderQuick({ displayName: 'quirky', branch: '' }, { hideRepoBadge: true })

    expect(markup).toContain('quirky')
    expect(markup).toContain(META_ROW)
    expect(markup).not.toContain('Detached HEAD @ abc123')
    expect(markup).toContain('Detached HEAD at abc123. You are viewing a commit, not a branch.')
    expect(markup).toContain('tabindex="0"')
  })

  it('omits the repeated branch metadata row when compact cards are enabled', () => {
    cardStore.worktreeCardProperties = []
    cardStore.settings = { compactWorktreeCards: true }

    const markup = renderQuick({ displayName: 'quick-action' }, { hideRepoBadge: true })

    expect(markup).not.toContain(META_ROW)
    expect(markup).toContain('tabindex="0"')
  })

  it('omits the branch metadata row when the workspace has a custom title', () => {
    cardStore.worktreeCardProperties = []
    cardStore.settings = { compactWorktreeCards: true }

    const markup = renderQuick({ displayName: 'Custom workspace' }, { hideRepoBadge: true })

    expect(markup).toContain('Custom workspace')
    expect(markup).not.toContain('>quick-action<')
    expect(markup).not.toContain(META_ROW)
    expect(markup).not.toContain('text-[11px] text-muted-foreground truncate leading-none')
  })

  it('uses the left status lane and primary badge when compact cards are disabled', () => {
    const markup = renderQuick(primary, { hideRepoBadge: true })

    expect(markup).toContain('primary')
    expect(markup).not.toContain('aria-label="Primary worktree"')
    expect(markup).toContain(META_ROW)
  })

  it('keeps unread in the status lane and moves primary into the title row when compact cards are enabled', () => {
    cardStore.settings = { compactWorktreeCards: true }

    const markup = renderQuick(primary, { hideRepoBadge: true })

    expect(markup).toContain('aria-label="Primary worktree"')
    expect(markup).not.toContain('>primary<')
    expect(markup).not.toContain(META_ROW)
  })

  it('hides delete by default for an inactive workspace', () => {
    expect(renderQuick()).not.toContain(DELETE_BUTTON)
  })

  it.each([
    {
      shows: 'shows delete as the top-right quick action while Option/Alt is held',
      overrides: {},
      props: {}
    },
    {
      shows:
        'shows delete as the quick action for folder workspace instances while Option/Alt is held',
      overrides: {
        id: 'repo-1::/repo::workspace:123e4567-e89b-12d3-a456-426614174000',
        path: '/repo'
      },
      props: { repo: makeRepo({ kind: 'folder' }) }
    },
    {
      shows: 'shows delete for a current workspace while Option/Alt is held',
      overrides: {},
      props: { isActive: true, isCurrentWorktree: true }
    }
  ])('$shows', ({ overrides, props }) => {
    cardView.deleteModifierPressed = true

    expect(renderQuick(overrides, props)).toContain(DELETE_BUTTON)
  })

  it('does not show delete for the main worktree while Option/Alt is held', () => {
    cardView.deleteModifierPressed = true

    expect(renderQuick({ isMainWorktree: true })).not.toContain(DELETE_BUTTON)
  })

  it.each([
    {
      rule: 'does not replace sleep with delete for a workspace with live activity',
      isActive: false
    },
    {
      rule: 'does not show sleep as the top-right quick action for an active workspace',
      isActive: true
    }
  ])('$rule', ({ isActive }) => {
    giveLiveActivity()

    const markup = renderQuick({}, { isActive })

    expect(markup).not.toContain(SLEEP_BUTTON)
    expect(markup).not.toContain(DELETE_BUTTON)
  })

  it('does not show delete when the workspace is current but not selected in the sidebar', () => {
    const props = { isCurrentWorktree: true }

    expect(renderQuick({}, props)).not.toContain(DELETE_BUTTON)
  })

  it('does not show the rebase operation chip on the card', () => {
    cardStore.gitConflictOperationByWorktree = { [quickActionId]: 'rebase' }

    const markup = renderQuick()

    expect(markup).not.toContain('Rebasing')
    expect(markup).toContain(META_ROW)
  })

  it('keeps non-rebase operation chips on the card', () => {
    cardStore.gitConflictOperationByWorktree = { [quickActionId]: 'merge' }

    const markup = renderQuick()

    expect(markup).toContain('Merging')
    expect(markup).toContain(META_ROW)
  })
})

describe('WorktreeCard for a delete that failed partway', () => {
  const FAILURE = "error: failed to delete '/repo/worktrees/one': Operation not permitted"
  const worktree: Partial<Worktree> = {
    id: 'worktree-1',
    path: '/repo/worktrees/one',
    displayName: 'Workspace one',
    branch: 'one'
  }
  // Static markup escapes the quotes in Git's message.
  const renderFailed = (overrides: Partial<Worktree> = {}): string =>
    renderCard({ ...worktree, ...overrides }).replaceAll('&#x27;', "'")

  beforeEach(() => {
    resetCardFixture()
  })

  it('says the delete failed, with the full error the host lists one hover away', () => {
    const markup = renderFailed({ removalError: FAILURE })

    expect(markup).toContain('data-worktree-card-delete-failed')
    expect(markup).toContain('Delete failed')
    // The tooltip primitive is rendered inline by this harness.
    expect(markup).toContain(FAILURE)
  })

  it('shows nothing extra on a normal row', () => {
    const markup = renderFailed()

    expect(markup).not.toContain('data-worktree-card-delete-failed')
    expect(markup).not.toContain('Delete failed')
  })

  it('shows Deleting instead once the retry starts', () => {
    cardStore.deleteStateByWorktreeId = { 'worktree-1': { isDeleting: true, error: null } }

    const markup = renderFailed({ removalError: FAILURE })

    expect(markup).not.toContain('data-worktree-card-delete-failed')
    expect(markup).toContain('Deleting')
  })
})

describe('WorktreeCard lineage indicators', () => {
  const child: Partial<Worktree> = {
    id: 'repo-1::/repo/worktrees/child',
    path: '/repo/worktrees/child',
    displayName: 'Child workspace',
    branch: 'child-workspace'
  }

  beforeEach(() => {
    resetCardFixture()
    cardStore.worktreeCardProperties = []
  })

  it('does not render parent lineage badge copy on workspace cards', () => {
    const markup = renderCard(child)

    expect(markup).not.toContain('Parent workspace')
    expect(markup).not.toContain('parent:')
    expect(markup).not.toContain('from master')
    expect(markup).not.toContain('Missing parent')
    expect(markup).toContain('overflow-hidden')
  })

  it('keeps the child workspace toggle chip', () => {
    const markup = renderCard(child, {
      lineageChildCount: 1,
      lineageCollapsed: false,
      onLineageToggle: vi.fn()
    })

    expect(markup).toContain('aria-label="Hide 1 child workspace"')
    expect(markup).toContain('1 child')
    expect(markup).not.toContain('Parent workspace')
  })
})
