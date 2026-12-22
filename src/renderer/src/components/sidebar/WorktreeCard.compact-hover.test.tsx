import { beforeEach, describe, expect, it } from 'vitest'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import { getExecutionHostLabel } from '../../../../shared/execution-host'
import {
  COMPACT_NEW_CARDS,
  DETAILED_NEW_CARDS,
  cacheHostedReview,
  cardActions,
  cardStore,
  cardView,
  makeHostedReview,
  makePortScan,
  makeRepo,
  makeWorktree,
  renderCard,
  resetCardFixture
} from './worktree-card-fixture'

const HOVER_DELAY = 'data-hover-open-delay="100"'
const HOVER_DELAYS = /data-hover-open-delay="100"/g
const META_ROW = 'data-worktree-card-meta-row=""'
const BRANCH = 'feature/local-branch'
const NOTE = 'Reviewer handoff note'
const linkedTasks = { linkedIssue: 123, linkedLinearIssue: 'ENG-123', comment: NOTE }
const allLinked = { ...linkedTasks, linkedPR: 456 }
const folderRepo = { repo: makeRepo({ kind: 'folder' }), hideRepoBadge: true }
const docsFolder = { displayName: 'Docs folder', branch: '', path: '/Users/x/projects/my-app' }
const lineageChild = { lineageChildren: <div data-lineage-child-card="">Child card</div> }

function surfaceTagOf(markup: string): string | undefined {
  return markup.match(/<div[^>]*data-worktree-card-surface="true"[^>]*>/)?.[0]
}

function expectIdentityBodyIsHoverTrigger(markup: string): void {
  const surfaceTag = surfaceTagOf(markup)
  const triggerTag = markup.match(/<div[^>]*data-worktree-card-hover-trigger=""[^>]*>/)?.[0]

  expect(surfaceTag).toBeDefined()
  expect(surfaceTag).not.toContain('data-hover-card-trigger=""')
  expect(surfaceTag).not.toContain('group/worktree-card')
  expect(triggerTag).toBeDefined()
  expect(triggerTag).toContain('data-hover-card-trigger=""')
  expect(triggerTag).toContain('group/worktree-card')
}

function expectAggregateTimerCall(active: boolean): void {
  expect(cardActions.usePromptCacheCountdownStartedAt).toHaveBeenCalledWith(
    makeWorktree().id,
    active
  )
}

function runCacheTimerWhenActive(): void {
  cardActions.usePromptCacheCountdownStartedAt.mockImplementation(
    (_worktreeId: string, active = true) => (active ? 10_000 : null)
  )
}

function showCompactInlineAgents(rows: DashboardAgentRow[]): void {
  cardStore.worktreeCardProperties = ['status', 'inline-agents']
  cardStore.agentActivityDisplayMode = 'compact'
  cardView.agentRows = rows
}

const oneAgentRow = (): DashboardAgentRow[] => [
  // SAFETY: the card only counts these rows; the list component is mocked.
  {} as DashboardAgentRow
]

describe('WorktreeCard compact hover details', () => {
  beforeEach(() => {
    resetCardFixture()
    cardView.inlineHoverCard = true
    cardView.activityStatus = 'active'
    cardStore.worktreeCardProperties = ['status', 'ports']
    cardStore.settings = { compactWorktreeCards: true }
  })

  it('shows PR and live port details from the compact worktree card hover', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cacheHostedReview(makeHostedReview())
    cardStore.workspacePortScan = makePortScan(makeWorktree())

    const markup = renderCard({ linkedPR: 456 })

    expect(markup).toContain('data-worktree-title-inline-rename=""')
    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup).toContain(HOVER_DELAY)
    expect(markup).toContain('PR #456')
    expect(markup).toContain('Fix stale GH PR')
    expect(markup).toContain('Live Ports')
    expect(markup).toContain('58941')
    expect(markup).not.toContain(META_ROW)
    expect(markup).toContain('aria-label="1 live port"')
  })

  it('shows hidden task, notes, and port details from the compact worktree card hover', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cardStore.worktreeCardProperties = ['status']
    cardStore.workspacePortScan = makePortScan(makeWorktree())

    const markup = renderCard(allLinked)

    expect(markup).toContain(HOVER_DELAY)
    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup).toContain('Issue #123')
    expect(markup).toContain('ENG-123 · Linear')
    expect(markup).toContain(NOTE)
    expect(markup).toContain('Live Ports')
    expect(markup).toContain('58941')
    expect(markup).not.toContain(META_ROW)
  })

  it('reads linked issue details from the local repo-owner cache while a runtime is focused', () => {
    cardStore.settings = { activeRuntimeEnvironmentId: 'env-1', ...COMPACT_NEW_CARDS }
    cardStore.worktreeCardProperties = ['status']
    const issueEntry = (title: string) => ({
      data: { number: 123, title, state: 'open', url: null },
      fetchedAt: Date.now()
    })
    cardStore.issueCache = {
      'repo-1::123': issueEntry('Local owner issue'),
      'runtime:env-1::repo-1::123': issueEntry('Runtime fallback issue')
    }

    const markup = renderCard({ linkedIssue: 123 })

    expect(markup).toContain('Local owner issue')
    expect(markup).not.toContain('Runtime fallback issue')
    expect(markup).not.toContain('Loading issue')
  })

  it('shows selected task and note metadata on the compact card title row', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'issue', 'linear-issue', 'comment']

    const markup = renderCard(linkedTasks)

    expect(markup).not.toContain(META_ROW)
    expect(markup).toContain('Linked issue #123')
    expect(markup).toContain('Linked Linear ENG-123')
    expect(markup).toContain('Workspace notes')
  })

  it('keeps selected task and note metadata above the compact branch row', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'branch', 'issue', 'linear-issue', 'comment']

    const markup = renderCard(linkedTasks)
    const issueIndex = markup.indexOf('Linked issue #123')
    const branchRowIndex = markup.indexOf(META_ROW)

    expect(issueIndex).toBeGreaterThanOrEqual(0)
    expect(branchRowIndex).toBeGreaterThanOrEqual(0)
    expect(issueIndex).toBeLessThan(branchRowIndex)
    expect(markup).toContain('Linked Linear ENG-123')
    expect(markup).toContain('Workspace notes')
    expect(markup).toContain(BRANCH)
  })

  it('names the host in the hover when the card suppresses its host badge', () => {
    expect(renderCard()).toContain(`Host ${getExecutionHostLabel('local')}`)
  })

  it('opens one hover with the branch identity on detailed cards by default', () => {
    cardStore.settings = { compactWorktreeCards: false }
    cardStore.worktreeCardProperties = ['status', 'issue', 'linear-issue', 'comment', 'ports']

    const markup = renderCard({ displayName: 'Human title' })

    expect(markup.match(HOVER_DELAYS)).toHaveLength(1)
    expect(markup).toContain(BRANCH)
    expect(markup).toContain('Human title')
  })

  it('uses one identity hover even when detailed metadata icons are visible when new card style is on', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'issue', 'linear-issue', 'comment', 'ports']

    const markup = renderCard(allLinked)

    expect(markup).toContain('Workspace metadata')
    expect(markup).not.toContain(META_ROW)
    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup.match(HOVER_DELAYS)).toHaveLength(1)
    expect(markup).toContain(NOTE)
  })

  it('keeps long workspace and branch identity in hover details when the branch row is hidden', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'comment']
    const branch = 'bug-hold-to-talk-speech-to-text-option-no-longer-works'
    const displayName = '[Bug]: Hold-to-talk speech-to-text option no longer works'

    const markup = renderCard({ branch, displayName, comment: NOTE })

    expect(markup).not.toContain(META_ROW)
    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup).toContain(displayName)
    expect(markup).toContain(branch)
    expect(markup).toContain(NOTE)
  })

  it('repeats a long workspace title inside the identity hover when branch is already visible', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'branch', 'comment']
    const longTitle =
      'Investigate why the worktree hover card title disappears behind single-line truncation'

    const markup = renderCard({ displayName: longTitle, comment: NOTE })

    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup.match(new RegExp(longTitle, 'g'))).toHaveLength(2)
    expect(markup).toContain(BRANCH)
    expect(markup).toContain(NOTE)
  })

  it('uses identity hover for identity-only new card worktrees with branch row visible', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'branch']

    const markup = renderCard({ displayName: 'Readable identity only' })

    expect(markup).toContain(META_ROW)
    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup.match(HOVER_DELAYS)).toHaveLength(1)
    expect(markup.match(/Readable identity only/g)).toHaveLength(2)
    expect(markup).toContain(BRANCH)
    expect(markup).not.toContain('Workspace metadata')
    expect(markup).not.toContain('Live Ports')
  })

  it('does not duplicate workspace identity when trimmed title equals branch', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'branch']

    const markup = renderCard({ displayName: `  ${BRANCH}  ` })

    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup.match(/feature\/local-branch/g)).toHaveLength(3)
  })

  it('opens one hover over the whole detailed card instead of one per metadata icon', () => {
    cardStore.settings = { compactWorktreeCards: false }
    cardStore.worktreeCardProperties = ['status', 'issue', 'linear-issue', 'comment', 'ports']

    const markup = renderCard(allLinked)

    expect(markup).toContain(META_ROW)
    expect(markup.match(HOVER_DELAYS)).toHaveLength(1)
    expect(markup).not.toContain('data-hover-open-delay="250"')
    expect(markup).toContain(NOTE)
  })

  it('keeps child card markup inside the parent card by default', () => {
    cardStore.settings = { compactWorktreeCards: false }
    cardStore.worktreeCardProperties = ['status', 'comment']

    const markup = renderCard({ comment: 'Parent note' }, lineageChild)

    expect(surfaceTagOf(markup)).toBeDefined()
    expect(surfaceTagOf(markup)).not.toContain('data-hover-card-trigger=""')
    expect(markup).toContain('data-worktree-lineage-children=""')
    expect(markup.indexOf('data-lineage-child-card=""')).toBeGreaterThanOrEqual(0)
  })

  it('suppresses inline agent rows in compact cards by default', () => {
    cardStore.worktreeCardProperties = ['status', 'inline-agents']

    expect(renderCard()).not.toContain('data-worktree-agents')
  })

  it('does not create a compact metadata row solely for an aggregate cache timer', () => {
    cardStore.worktreeCardProperties = ['status']
    runCacheTimerWhenActive()

    const markup = renderCard()

    expectAggregateTimerCall(false)
    expect(markup).not.toContain(META_ROW)
  })

  it('keeps unlink available for an auto-detected PR in the identity hover', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cacheHostedReview(makeHostedReview({ url: '' }), {
      linkedReviewHintKey: 'github:456',
      branchLookupGitHubPRNumber: 456
    })

    expect(renderCard()).toContain('More PR actions')
  })

  it('suppresses the aggregate cache timer when compact inline agents are visible', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    showCompactInlineAgents(oneAgentRow())

    const markup = renderCard()

    expect(markup).toContain('data-worktree-agents=""')
    expectAggregateTimerCall(false)
  })

  it('keeps status and agent tooltip targets outside the worktree details hover trigger', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    showCompactInlineAgents(oneAgentRow())

    const markup = renderCard()
    const statusIndex = markup.indexOf('data-worktree-card-status-slot=""')
    const triggerIndex = markup.indexOf('data-worktree-card-hover-trigger=""')
    const hoverContentIndex = markup.indexOf('data-hover-card-content=""')
    const agentsIndex = markup.indexOf('data-worktree-agents=""')

    expectIdentityBodyIsHoverTrigger(markup)
    expect(statusIndex).toBeGreaterThanOrEqual(0)
    expect(statusIndex).toBeLessThan(triggerIndex)
    expect(hoverContentIndex).toBeGreaterThan(triggerIndex)
    expect(agentsIndex).toBeGreaterThan(hoverContentIndex)
  })

  it('preserves the aggregate cache timer when compact inline agents are enabled but absent', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    showCompactInlineAgents([])
    runCacheTimerWhenActive()

    const markup = renderCard()

    expect(markup).toContain('data-worktree-agents=""')
    expect(markup).toContain('data-agent-count="0"')
    expectAggregateTimerCall(true)
  })

  it('keeps child card markup outside the parent hover trigger when new card style is on', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'comment']

    const markup = renderCard({ comment: 'Parent note' }, lineageChild)
    const surfaceIndex = markup.indexOf('data-worktree-card-surface="true"')
    const triggerIndex = markup.indexOf('data-worktree-card-hover-trigger=""')
    const hoverContentIndex = markup.indexOf('data-hover-card-content=""')
    const childIndex = markup.indexOf('data-lineage-child-card=""')

    expectIdentityBodyIsHoverTrigger(markup)
    expect(markup).toContain('data-worktree-lineage-children=""')
    expect(markup).toContain('group/worktree-card')
    expect(markup).not.toContain('group relative flex cursor-pointer')
    expect(markup).not.toContain('group/worktree-card relative flex cursor-pointer')
    expect(surfaceIndex).toBeGreaterThanOrEqual(0)
    expect(triggerIndex).toBeGreaterThan(surfaceIndex)
    expect(hoverContentIndex).toBeGreaterThanOrEqual(0)
    expect(childIndex).toBeGreaterThan(hoverContentIndex)
  })

  it('uses a centered parent row and raised title size when no meta row is visible', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status']

    const markup = renderCard({}, { hideRepoBadge: true })

    expect(markup).not.toContain(META_ROW)
    expect(markup).toContain('data-worktree-card-parent-content=""')
    expect(markup).toContain('items-center')
    expect(markup).toContain('w-5 items-center')
    expect(markup).toContain('text-[13px] leading-5')
  })

  it('does not show a folder path row in new-card mode when no project groups exist', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'branch']

    const markup = renderCard({ ...docsFolder, path: ` ${docsFolder.path} ` }, folderRepo)

    expect(markup).not.toContain(META_ROW)
    expect(markup).toContain('Docs folder')
    expect(markup).not.toContain(docsFolder.path)
  })

  it('shows a folder path row in new-card mode through the branch setting when project groups exist', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'branch']
    cardStore.projectGroups = [{ id: 'group-1' }]

    const markup = renderCard({ ...docsFolder, path: ` ${docsFolder.path} ` }, folderRepo)

    expect(markup).toContain(META_ROW)
    expect(markup).toContain(` ${docsFolder.path} `)
    expect(markup).not.toContain('>Folder</span>')
  })

  it('keeps hidden folder path identity available from the new-card hover', () => {
    cardStore.settings = DETAILED_NEW_CARDS
    cardStore.worktreeCardProperties = ['status']
    cardStore.projectGroups = [{ id: 'group-1' }]

    const markup = renderCard(docsFolder, folderRepo)

    expect(markup).not.toContain(META_ROW)
    expect(markup).toContain(HOVER_DELAY)
    expect(markup).toContain(docsFolder.path)
    expect(markup).toContain('Docs folder')
  })

  it.each([
    { cards: 'migrated Default', settings: { compactWorktreeCards: false } },
    { cards: 'compact new-style', settings: COMPACT_NEW_CARDS }
  ])('shows the branch row for $cards cards with branch enabled', ({ settings }) => {
    cardStore.settings = settings
    cardStore.worktreeCardProperties = ['status', 'branch']

    const markup = renderCard({ displayName: 'Human title' })

    expect(markup).toContain(META_ROW)
    expect(markup).toContain(BRANCH)
  })

  it('keeps compact card branch hidden in the row but available from title hover by default', () => {
    cardStore.worktreeCardProperties = ['status', 'branch']

    const markup = renderCard({ displayName: 'Human title' })

    expect(markup).not.toContain(META_ROW)
    expect(markup).toContain(HOVER_DELAY)
    expect(markup).toContain(BRANCH)
  })
})
