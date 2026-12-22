import { beforeEach, describe, expect, it } from 'vitest'
import type { PRInfo } from '../../../../shared/github/pull-request-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { COMPACT_WORKTREE_CARD_PROPERTIES } from '../../../../shared/worktree/card-properties'
import {
  COMPACT_NEW_CARDS,
  DETAILED_LEGACY_CARDS,
  cacheBranchPR,
  cacheHostedReview,
  cardStore,
  cardView,
  makeHostedReview,
  makePortScan,
  makePRInfo,
  makeWorktree,
  renderCard,
  resetCardFixture
} from './worktree-card-fixture'

const NEW_STYLE = { experimentalNewWorktreeCardStyle: true }
const NOTE = 'Reviewer handoff note'
const allLinked = {
  linkedIssue: 123,
  linkedLinearIssue: 'ENG-123',
  linkedPR: 456,
  comment: NOTE
}
const automationProvenance: NonNullable<Worktree['automationProvenance']> = {
  kind: 'created-by-automation',
  automationId: 'automation-1',
  automationNameSnapshot: 'Nightly triage automation',
  automationRunId: 'run-1',
  automationRunTitleSnapshot: 'Nightly triage run',
  createdAt: 1,
  executionTargetType: 'local',
  executionTargetId: 'local',
  projectId: 'repo-1',
  repoId: 'repo-1',
  hostId: 'local'
}

function inlineRenameTitleTag(markup: string): string {
  const match = markup.match(/<span[^>]*data-worktree-title-inline-rename=""[^>]*>/)
  expect(match).not.toBeNull()
  return match?.[0] ?? ''
}

function branchPR(overrides: Partial<PRInfo>): PRInfo {
  return makePRInfo({
    number: 6340,
    title: 'Remove split terminal from onboarding checklist',
    ...overrides
  })
}

describe('WorktreeCard linked PR display', () => {
  beforeEach(() => {
    resetCardFixture()
    cardView.activityStatus = 'active'
  })

  it('keeps linked GH PR status out of the left status slot by default', () => {
    const markup = renderCard({ linkedPR: 456 })

    expect(markup).toContain('Active')
    expect(markup).toContain('bg-agent-done')
    expect(markup).not.toContain('PR: Open')
    expect(markup).not.toContain('Linked PR #456')
  })

  it('keeps compact toggle-off unread and read-title visuals legacy', () => {
    cardStore.settings = { compactWorktreeCards: true, experimentalNewWorktreeCardStyle: false }
    cacheHostedReview(makeHostedReview({ status: 'failure' }))

    const unreadMarkup = renderCard({ linkedPR: 456, isUnread: true })
    const readTitleTag = inlineRenameTitleTag(renderCard({ linkedPR: 456 }))

    expect(unreadMarkup).toContain('aria-label="Mark as read"')
    expect(unreadMarkup).toContain('text-agent-question')
    expect(unreadMarkup).not.toContain('PR checks: Failed · Mark read')
    expect(unreadMarkup).not.toContain('size-[13px] translate-x-px')
    expect(readTitleTag).toContain('font-normal text-foreground')
    expect(readTitleTag).not.toContain('text-foreground/80')
  })

  it('applies experimental unread status and read-title visuals only when enabled', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cacheHostedReview(makeHostedReview({ status: 'failure' }))

    const unreadMarkup = renderCard({ linkedPR: 456, isUnread: true })
    const readMarkup = renderCard({ linkedPR: 456 })

    expect(unreadMarkup).not.toContain('aria-label="Mark as read"')
    expect(unreadMarkup).toContain('PR checks: Failed · Unread')
    expect(unreadMarkup).not.toContain('Mark read')
    expect(unreadMarkup).toContain('size-[13px] translate-x-px')
    expect(unreadMarkup).not.toContain('lucide-bell')
    expect(unreadMarkup).not.toContain('text-agent-question')
    expect(unreadMarkup).toContain('data-worktree-status-lane-unread=""')
    expect(unreadMarkup).toContain('data-worktree-unread-alert=""')
    expect(unreadMarkup).toContain('bg-agent-question')
    expect(inlineRenameTitleTag(unreadMarkup)).toContain('font-semibold text-foreground')
    expect(inlineRenameTitleTag(readMarkup)).toContain('font-normal text-foreground/80')
  })

  it('shows linked GH PR status in the left status slot before hosted review details are cached when new card style is on', () => {
    cardStore.settings = NEW_STYLE

    const markup = renderCard({ linkedPR: 456 })

    expect(markup).toContain('PR: Open')
    expect(markup).not.toContain('Linked PR #456')
  })

  it('does not show cached branch PR details when the worktree has no linked PR', () => {
    cacheHostedReview(makeHostedReview({ title: 'Stale branch PR' }), {
      linkedReviewHintKey: 'github:456'
    })
    cacheBranchPR(makePRInfo({ title: 'Stale branch PR' }))

    const markup = renderCard()

    expect(markup).not.toContain('PR #456')
    expect(markup).not.toContain('Stale branch PR')
  })

  it('shows branch-discovered GH PR status when the worktree has no linked PR', () => {
    cardStore.settings = NEW_STYLE
    cacheHostedReview(makeHostedReview({ title: 'Branch PR' }), {
      linkedReviewHintKey: 'github:456',
      branchLookupGitHubPRNumber: 456
    })
    cacheBranchPR(makePRInfo({ title: 'Branch PR' }))

    const markup = renderCard()

    expect(markup).toContain('PR checks: Passing')
    expect(markup).toContain('text-status-success-foreground/80')
    expect(markup).not.toContain('Branch')
  })

  it.each([
    {
      rule: 'keeps the stored branch title by default when a hosted review title is available',
      settings: null,
      shown: 'feature/local-branch',
      hidden: 'Fix stale GH PR'
    },
    {
      rule: 'uses the hosted review title when new card style is on and stored title is the branch',
      settings: NEW_STYLE,
      shown: 'Fix stale GH PR',
      hidden: 'feature/local-branch'
    }
  ])('$rule', ({ settings, shown, hidden }) => {
    cardStore.settings = settings
    cacheHostedReview(makeHostedReview())

    const markup = renderCard({ displayName: 'feature/local-branch', linkedPR: 456 })

    expect(markup).toContain('data-worktree-title-inline-rename=""')
    expect(markup).toContain(`>${shown}</span>`)
    expect(markup).not.toContain(`>${hidden}</span>`)
  })

  it('shows task and notes metadata while keeping PR out of the right metadata list', () => {
    cardStore.settings = NEW_STYLE
    cardStore.worktreeCardProperties = ['status', 'issue', 'linear-issue', 'comment']

    const markup = renderCard(allLinked)

    expect(markup).toContain('Linked issue #123')
    expect(markup).toContain('Linked Linear ENG-123')
    expect(markup).toContain('PR: Open')
    expect(markup).not.toContain('Linked PR #456')
    expect(markup).toContain('Workspace notes')
    expect(markup).not.toContain('data-slot="badge"')
    expect(markup).not.toContain('Loading issue')
    expect(markup).not.toContain(NOTE)
  })

  it('shows selected task and notes metadata on compact cards when new card style is on', () => {
    cardStore.settings = COMPACT_NEW_CARDS
    cardStore.worktreeCardProperties = ['status', 'issue', 'linear-issue', 'comment']

    const markup = renderCard(allLinked)

    expect(markup).toContain('Linked issue #123')
    expect(markup).toContain('Linked Linear ENG-123')
    expect(markup).not.toContain('Linked PR #456')
    expect(markup).toContain('Workspace notes')
    expect(markup).not.toContain('data-worktree-card-meta-row=""')
    expect(markup).not.toContain(NOTE)
  })

  it('hides individual metadata surfaces when their card properties are disabled', () => {
    cardStore.worktreeCardProperties = []

    const markup = renderCard(allLinked)

    expect(markup).not.toContain('Linked issue #123')
    expect(markup).not.toContain('Linked Linear ENG-123')
    expect(markup).not.toContain('Linked PR #456')
    expect(markup).not.toContain('Workspace notes')
    expect(markup).not.toContain(NOTE)
  })

  it.each([
    {
      rule: 'shows automation-created workspaces as a metadata icon property',
      settings: null,
      properties: ['status', 'automation'] as const,
      labels: 1
    },
    {
      rule: 'hides the automation metadata icon in compact card mode by preset default',
      settings: { compactWorktreeCards: true },
      properties: COMPACT_WORKTREE_CARD_PROPERTIES,
      labels: 0
    },
    {
      rule: 'shows the automation metadata icon in compact card mode when manually enabled',
      settings: { compactWorktreeCards: true },
      properties: ['status', 'automation'] as const,
      labels: 1
    },
    {
      rule: 'hides automation-created card surfaces when the Automation property is disabled',
      settings: null,
      properties: ['status'] as const,
      labels: 0
    }
  ])('$rule', ({ settings, properties, labels }) => {
    cardStore.settings = settings
    cardStore.worktreeCardProperties = [...properties]

    const markup = renderCard({ automationProvenance })

    expect(markup.match(/Created by automation/g)?.length ?? 0).toBe(labels)
    expect(markup).not.toContain('>Automation</span>')
    if (labels === 0) {
      expect(markup).not.toContain('Nightly triage automation')
    }
  })

  it('hides live port metadata when the Ports card property is disabled', () => {
    cardStore.workspacePortScan = makePortScan(makeWorktree())
    cardStore.worktreeCardProperties = []

    const markup = renderCard()

    expect(markup).not.toContain('live port')
    expect(markup).not.toContain('Live Ports')
    expect(markup).not.toContain('58941')
  })

  it('renders linked PR status in the left status slot instead of the right metadata list', () => {
    cardStore.settings = NEW_STYLE
    cacheHostedReview(makeHostedReview({ status: 'failure' }))

    const markup = renderCard({ linkedPR: 456 })

    expect(markup).toContain('PR checks: Failed')
    expect(markup).toContain('text-destructive/85')
    expect(markup).not.toContain('Linked PR #456')
    expect(markup).not.toContain('CI checks')
  })

  it('uses branch PR cache for the status slot before hosted-review metadata warms', () => {
    cardStore.settings = NEW_STYLE
    cacheBranchPR(branchPR({ state: 'merged', headSha: 'abc123' }))

    const markup = renderCard()

    expect(markup).toContain('PR: Merged')
    expect(markup).toContain('text-status-completed/70')
    expect(markup).not.toContain('Branch')
    expect(markup).not.toContain('lucide-git-branch')
  })

  it('reads the local branch PR cache for a known local repo while a runtime is focused', () => {
    cardStore.settings = { activeRuntimeEnvironmentId: 'env-win', ...NEW_STYLE }
    cacheBranchPR(branchPR({ number: 6341, checksStatus: 'pending' }))
    cacheBranchPR(null, Date.now(), 'runtime:env-win::repo-1::feature/local-branch')

    const markup = renderCard()

    expect(markup).toContain('PR checks: Pending')
    expect(markup).not.toContain('Branch')
    expect(markup).not.toContain('lucide-git-branch')
  })

  it.each([
    {
      rule: 'keeps the detailed right-side PR badge during a transient hosted-review miss',
      miss: { fetchedAt: 100 },
      prFetchedAt: 200
    },
    {
      rule: 'keeps the detailed PR badge when a transient miss still has an older review hint',
      miss: { fetchedAt: 100, linkedReviewHintKey: 'github:999' },
      prFetchedAt: 200
    }
  ])('$rule', ({ miss, prFetchedAt }) => {
    cardStore.settings = DETAILED_LEGACY_CARDS
    cardStore.worktreeCardProperties = ['pr']
    cacheHostedReview(null, miss)
    cacheBranchPR(branchPR({}), prFetchedAt)

    const markup = renderCard()

    expect(markup).toContain('Linked PR #6340')
    expect(markup).not.toContain('Linked PR #456')
  })

  it('keeps durable non-GitHub linked review metadata ahead of branch PR cache', () => {
    cardStore.settings = DETAILED_LEGACY_CARDS
    cardStore.worktreeCardProperties = ['pr']
    cacheHostedReview(null, { fetchedAt: 100 })
    cacheBranchPR(branchPR({}), 200)

    const markup = renderCard({ linkedGitLabMR: 77 })

    expect(markup).toContain('Linked MR #77')
    expect(markup).not.toContain('Linked PR #6340')
  })

  it.each([
    {
      rule: 'does not resurrect an older PR cache entry after a newer hosted-review miss',
      prFetchedAt: 100
    },
    {
      rule: 'does not resurrect PR cache on the same millisecond as a hosted-review miss',
      prFetchedAt: 200
    }
  ])('$rule', ({ prFetchedAt }) => {
    cardStore.settings = DETAILED_LEGACY_CARDS
    cardStore.worktreeCardProperties = ['pr']
    cacheHostedReview(null, { fetchedAt: 200 })
    cacheBranchPR(branchPR({}), prFetchedAt)

    expect(renderCard()).not.toContain('Linked PR #6340')
  })
})

describe('WorktreeCard merged PR fallback display', () => {
  const merged = { number: 6340, title: 'Merged PR still checked out', state: 'merged' } as const
  const provenance = {
    fetchedAt: 200,
    linkedReviewHintKey: 'github:6340',
    branchLookupGitHubPRNumber: 6340
  }

  beforeEach(() => {
    resetCardFixture()
    cardView.activityStatus = 'active'
    cardStore.settings = DETAILED_LEGACY_CARDS
    cardStore.worktreeCardProperties = ['pr']
    cacheHostedReview(null, { fetchedAt: 200 })
  })

  it('shows cached merged PR when a newer hosted-review miss still matches the worktree head', () => {
    cacheBranchPR(makePRInfo({ ...merged, headSha: 'abc123' }), 100)

    const markup = renderCard({ head: 'abc123' })

    expect(markup).toContain('Linked PR #6340')
    expect(markup).not.toContain('Branch')
  })

  it('suppresses cached merged PR after a newer hosted-review miss when the worktree head moved', () => {
    const title = 'Merged PR no longer checked out'
    cacheBranchPR(makePRInfo({ ...merged, title, headSha: 'old-head' }), 100)

    const markup = renderCard({ head: 'new-head' })

    expect(markup).not.toContain('Linked PR #6340')
    expect(markup).not.toContain(title)
  })

  it('does not let branch provenance resurrect a merged review after the worktree head moved', () => {
    const title = 'Stale proven merged PR'
    cacheHostedReview(makeHostedReview({ ...merged, title, headSha: 'old-head' }), provenance)

    const markup = renderCard({ head: 'new-head' })

    expect(markup).not.toContain('Linked PR #6340')
    expect(markup).not.toContain(title)
  })

  it('keeps proven merged review visible when the worktree head is a confirmed PR commit', () => {
    cacheHostedReview(
      makeHostedReview({
        ...merged,
        title: 'Confirmed proven merged PR',
        headSha: 'final-head',
        confirmedContainedHeadOid: 'behind-head'
      }),
      provenance
    )

    expect(renderCard({ head: 'behind-head' })).toContain('Linked PR #6340')
  })
})
