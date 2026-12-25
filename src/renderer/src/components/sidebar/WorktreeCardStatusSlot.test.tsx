import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorktreeCardStatusSlot } from './WorktreeCardStatusSlot'
import type { WorktreeCardPrDisplay } from '../../../../shared/sidebar-list/worktree-card-pr-display'
import { summarizeWorkspaceReviewChecks } from '../../../../shared/workspace-review-checks'
import { getWorkspaceAttachmentKey } from '../../../../shared/workspace-attachment-normalization'
import { referenceAttachment, referenceReview } from './workspace-reference-fixtures.test-support'

const mocks = vi.hoisted(() => ({
  status: 'active',
  sleeping: false
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <span data-tooltip-root="">{children}</span>,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <span data-tooltip-content="">{children}</span>
  ),
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>
}))

vi.mock('./use-worktree-activity-status', () => ({
  useWorktreeActivityStatus: () => mocks.status
}))

vi.mock('./use-worktree-sleep-state', () => ({
  useIsSleepingWorktree: () => mocks.sleeping
}))

type SlotProps = React.ComponentProps<typeof WorktreeCardStatusSlot>

const UNREAD = { showUnreadAction: true, isUnread: true, unreadTooltip: 'Mark as read' }

function renderSlot(props: Partial<SlotProps> = {}): string {
  return renderToStaticMarkup(
    <WorktreeCardStatusSlot
      worktreeId="wt-1"
      showStatus
      showUnreadAction={false}
      isUnread={false}
      unreadTooltip="Mark as unread"
      onPointerDown={vi.fn()}
      onToggleUnread={vi.fn()}
      {...props}
    />
  )
}

describe('WorktreeCardStatusSlot', () => {
  beforeEach(() => {
    mocks.status = 'active'
    mocks.sleeping = false
  })

  const review: WorktreeCardPrDisplay = {
    provider: 'github',
    number: 123,
    title: 'Review me',
    state: 'open',
    status: 'failure'
  }
  const gitlabReview: WorktreeCardPrDisplay = {
    provider: 'gitlab',
    number: 456,
    title: 'Review me',
    state: 'open',
    status: 'pending'
  }

  it('uses checks from every attached review rather than the legacy passing review', () => {
    const items = [referenceAttachment(1), referenceAttachment(2)]
    const details = Object.fromEntries(
      items.map((item) => [
        getWorkspaceAttachmentKey(item),
        {
          review: referenceReview(item.number, {
            status: item.number === 1 ? 'success' : 'failure'
          })
        }
      ])
    )
    const markup = renderSlot({
      unreadTooltip: '',
      newCardStyle: true,
      prDisplay: { ...review, status: 'success' },
      reviewChecks: summarizeWorkspaceReviewChecks(items, details)
    })
    expect(markup).toContain('Reviews: 2 · Checks: Failed')
    expect(markup).toContain('text-destructive/85')
    expect(markup).not.toContain('checks: Passing')
  })
  it('keeps incomplete collection checks neutral instead of claiming passing', () => {
    const items = [referenceAttachment(1), referenceAttachment(2)]
    const markup = renderSlot({
      unreadTooltip: '',
      newCardStyle: true,
      prDisplay: { ...review, status: 'success' },
      reviewChecks: summarizeWorkspaceReviewChecks(items, {})
    })
    expect(markup).toContain('Reviews: 2 · Checks: Unknown')
    expect(markup).toContain('text-muted-foreground')
    expect(markup).not.toContain('text-agent-done')
  })
  it.each([{ items: [] }, { items: [referenceAttachment(1)] }])(
    'preserves discovered and singleton review lifecycle glyphs',
    ({ items }) => {
      const markup = renderSlot({
        unreadTooltip: '',
        newCardStyle: true,
        prDisplay: { ...review, state: 'draft' },
        reviewChecks: summarizeWorkspaceReviewChecks(items, {})
      })
      expect(markup).toContain('PR: Draft')
      expect(markup).toContain('lucide-git-pull-request-draft')
      expect(markup).not.toContain('Reviews:')
    }
  )

  it('lets the unread bell replace the visual status dot by default', () => {
    const markup = renderSlot(UNREAD)

    expect(markup).toContain('aria-label="Mark as read"')
    expect(markup).toContain('Mark as read')
    expect(markup).not.toContain('Active · Mark as read')
    expect(markup).not.toContain('bg-agent-done')
    expect(markup).toContain('text-agent-question')
  })

  it('overlays an unread badge on the status dot when new card style is on', () => {
    const markup = renderSlot({ ...UNREAD, newCardStyle: true })

    expect(markup).not.toContain('aria-label="Mark as read"')
    expect(markup).not.toContain('Mark as read')
    expect(markup).toContain('Active · Unread')
    expect(markup).toContain('data-worktree-status-lane-unread=""')
    expect(markup).toContain('data-worktree-unread-alert=""')
    expect(markup).toContain('bg-agent-question')
    expect(markup).toContain('bg-agent-done')
    expect(markup).not.toContain('lucide-bell')
    expect(markup).not.toContain('text-agent-question')
  })

  it('suppresses the new-card unread badge while unread status is working', () => {
    mocks.status = 'working'
    const markup = renderSlot({ ...UNREAD, newCardStyle: true })

    expect(markup).toContain('Working · Unread')
    expect(markup).toContain('border-agent-working')
    expect(markup).not.toContain('data-worktree-status-lane-unread=""')
    expect(markup).not.toContain('data-worktree-unread-alert=""')
    expect(markup).not.toContain('aria-label="Mark as read"')
    expect(markup).not.toContain('lucide-bell')
    expect(markup).not.toContain('text-agent-question')
  })

  it('suppresses the new-card unread badge while unread status is permission', () => {
    mocks.status = 'permission'
    const markup = renderSlot({ ...UNREAD, newCardStyle: true })

    expect(markup).toContain('Needs permission · Unread')
    expect(markup).toContain('bg-agent-question')
    expect(markup).not.toContain('lucide-message-circle-question-mark')
    expect(markup).not.toContain('data-worktree-status-lane-unread=""')
    expect(markup).not.toContain('data-worktree-unread-alert=""')
    expect(markup).not.toContain('aria-label="Mark as read"')
    expect(markup).not.toContain('lucide-bell')
  })

  it.each([
    ['working', 'Working'],
    ['permission', 'Needs permission']
  ])('lets a live %s status outrank the legacy unread bell', (status, label) => {
    mocks.status = status
    const markup = renderSlot(UNREAD)

    // the button keeps the read action even though the bell glyph yields to live status
    expect(markup).toContain('aria-label="Mark as read"')
    expect(markup).toContain(`${label} · Mark as read`)
    expect(markup).not.toContain('text-agent-question drop-shadow-sm')
    expect(markup).not.toContain('data-worktree-unread-alert=""')
  })

  it('shows status in the unread toggle affordance', () => {
    const markup = renderSlot({ showUnreadAction: true })

    expect(markup).toContain('Active · Mark as unread')
    expect(markup).toContain('bg-agent-done')
    expect(markup.match(/data-tooltip-root/g)).toHaveLength(1)
  })

  it('keeps the quiet active dot ahead of PR status by default', () => {
    const markup = renderSlot({ prDisplay: review })

    expect(markup).toContain('Active')
    expect(markup).toContain('bg-agent-done')
    expect(markup).not.toContain('PR checks: Failed')
  })

  it('uses PR status instead of the quiet active dot when new card style is on', () => {
    const markup = renderSlot({ prDisplay: review, newCardStyle: true })

    expect(markup).toContain('PR checks: Failed')
    expect(markup).toContain('inline-flex size-5 items-center justify-center')
    expect(markup).toContain('size-[13px] translate-x-px')
    expect(markup).toContain('text-destructive/85')
    expect(markup).not.toContain('bg-agent-done')
    expect(markup).not.toContain('data-tooltip-root')
  })

  it('uses the unified compact review glyph for GitLab MR status', () => {
    const markup = renderSlot({ prDisplay: gitlabReview, newCardStyle: true })

    expect(markup).toContain('MR checks: Pending')
    expect(markup).toContain('viewBox="0 0 16 16"')
    expect(markup).toContain('size-[13px] translate-x-px')
    expect(markup).toContain('text-status-warning-foreground/85')
    expect(markup).not.toContain('lucide-git-merge')
  })

  it('uses PR status instead of the quiet done dot when new card style is on', () => {
    mocks.status = 'done'
    const markup = renderSlot({ prDisplay: review, newCardStyle: true })

    expect(markup).toContain('PR checks: Failed')
    expect(markup).not.toContain('bg-agent-done')
  })

  it('keeps sleeping distinct from PR status when new card style is on', () => {
    // Why done, not inactive: a slept workspace keeps its retained done rows,
    // so its status still reads 'done' — the exact case from #19624.
    mocks.status = 'done'
    mocks.sleeping = true
    const markup = renderSlot({ prDisplay: review, newCardStyle: true })

    // Why: sleep must stay distinct from awake completion; sleeping never collapses into PR.
    expect(markup).toContain('Sleeping')
    expect(markup).toContain('data-sleeping-ring')
    expect(markup).not.toContain('PR checks: Failed')
    expect(markup).not.toContain('text-destructive/85')
    expect(markup).not.toContain('bg-neutral-500/40')
  })

  it('shows the sleeping ring in the default card style', () => {
    mocks.status = 'done'
    mocks.sleeping = true
    const markup = renderSlot()

    expect(markup).toContain('Sleeping')
    expect(markup).toContain('data-sleeping-ring')
  })

  it('keeps sleeping ring distinct from the awake green dot when new card style is on', () => {
    mocks.status = 'done'
    mocks.sleeping = true
    const markup = renderSlot({ newCardStyle: true })

    expect(markup).toContain('Sleeping')
    expect(markup).toContain('data-sleeping-ring')
    expect(markup).not.toContain('lucide-git-branch')
    expect(markup).not.toContain('bg-agent-done')
    expect(markup).not.toContain('bg-neutral-500/40')
  })

  it('distinguishes awake branch from sleeping ring when new card style is on', () => {
    mocks.status = 'done'
    const awakeMarkup = renderSlot({ newCardStyle: true, hasBranchIdentity: true })
    expect(awakeMarkup).toContain('Branch')
    expect(awakeMarkup).toContain('lucide-git-branch')
    expect(awakeMarkup).not.toContain('data-sleeping-ring')
    mocks.sleeping = true
    const sleepingMarkup = renderSlot({ newCardStyle: true, hasBranchIdentity: true })
    // Why: sleeping wins over the branch lane, even with an identity present.
    expect(sleepingMarkup).toContain('Sleeping')
    expect(sleepingMarkup).toContain('data-sleeping-ring')
    expect(sleepingMarkup).not.toContain('lucide-git-branch')
  })

  it('shows the green awake dot for quiet done workspaces when new card style is on', () => {
    mocks.status = 'done'
    const markup = renderSlot({ newCardStyle: true })

    expect(markup).toContain('Done')
    expect(markup).toContain('text-agent-done')
    expect(markup).not.toContain('lucide-git-branch')
    expect(markup).not.toContain('data-sleeping-ring')
    expect(markup).toContain('data-tooltip-root')
  })

  it('keeps working activity ahead of PR status in new card style', () => {
    mocks.status = 'working'
    const markup = renderSlot({ prDisplay: review, newCardStyle: true })

    expect(markup).toContain('Working')
    expect(markup).toContain('inline-flex size-5 items-center justify-center')
    expect(markup).toContain('border-agent-working')
    expect(markup).toContain('data-tooltip-root')
    expect(markup).toContain('data-tooltip-content="">Working')
    expect(markup).not.toContain('PR checks: Failed')
  })

  it('keeps permission activity ahead of PR status in new card style', () => {
    mocks.status = 'permission'
    const markup = renderSlot({ prDisplay: review, newCardStyle: true })

    expect(markup).toContain('Needs permission')
    expect(markup).toContain('bg-agent-question')
    expect(markup).not.toContain('lucide-message-circle-question-mark')
    expect(markup).toContain('data-tooltip-root')
    expect(markup).toContain('data-tooltip-content="">Needs permission')
    expect(markup).not.toContain('PR checks: Failed')
  })

  it('keeps unread ahead of PR status by default', () => {
    const markup = renderSlot({ ...UNREAD, prDisplay: review })

    expect(markup).toContain('aria-label="Mark as read"')
    expect(markup).toContain('Mark as read')
    expect(markup).not.toContain('Active · Mark as read')
    expect(markup).not.toContain('PR checks: Failed')
    expect(markup).not.toContain('bg-agent-done')
    expect(markup).toContain('text-agent-question')
  })

  it('overlays an unread badge on PR status when new card style is on', () => {
    const markup = renderSlot({ ...UNREAD, prDisplay: review, newCardStyle: true })

    expect(markup).not.toContain('aria-label="Mark as read"')
    expect(markup).not.toContain('Mark as read')
    expect(markup).toContain('PR checks: Failed · Unread')
    expect(markup).toContain('data-worktree-status-lane-unread=""')
    expect(markup).toContain('data-worktree-unread-alert=""')
    expect(markup).not.toContain('group/unread')
    expect(markup).not.toContain('cursor-pointer')
    expect(markup).toContain('text-destructive/85')
    expect(markup).toContain('bg-agent-question')
    expect(markup).not.toContain('lucide-bell')
    expect(markup).not.toContain('text-agent-question')
    expect(markup).not.toContain('bg-agent-done')
    expect(markup).not.toContain('data-tooltip-root')
  })

  it('overlays an unread badge on the sleeping ring in new card style', () => {
    mocks.status = 'done'
    mocks.sleeping = true
    const markup = renderSlot({ ...UNREAD, newCardStyle: true })

    expect(markup).toContain('Sleeping · Unread')
    expect(markup).toContain('data-worktree-status-lane-unread=""')
    expect(markup).toContain('data-worktree-unread-alert=""')
    expect(markup).not.toContain('Mark as read')
    expect(markup).not.toContain('group/unread')
    expect(markup).not.toContain('cursor-pointer')
    expect(markup).toContain('data-sleeping-ring')
    expect(markup).toContain('bg-agent-question')
    expect(markup).not.toContain('lucide-bell')
    expect(markup).not.toContain('text-agent-question')
    expect(markup).not.toContain('bg-agent-done')
    expect(markup).not.toContain('data-tooltip-root')
  })
})
