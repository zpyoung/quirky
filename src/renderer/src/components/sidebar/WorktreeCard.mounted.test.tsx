// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as TitleInlineRenameModule from './WorktreeTitleInlineRename'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  cacheHostedReview,
  cardActions,
  cardElement,
  cardStore,
  cardView,
  makePortScan,
  makeWorktree,
  resetCardFixture
} from './worktree-card-fixture'

const titleRename = vi.hoisted(() => ({ stubbed: false }))

vi.mock('./WorktreeTitleInlineRename', async (importOriginal) => {
  const real = await importOriginal<typeof TitleInlineRenameModule>()
  return {
    ...real,
    WorktreeTitleInlineRename: (
      props: React.ComponentProps<typeof real.WorktreeTitleInlineRename>
    ) =>
      titleRename.stubbed ? (
        <span data-testid="inline-rename" data-disabled={props.disabled ? 'true' : 'false'}>
          {props.displayName}
        </span>
      ) : (
        <real.WorktreeTitleInlineRename {...props} />
      )
  }
})

let container: HTMLDivElement
let root: Root

function mount(element: React.ReactElement): void {
  act(() => {
    root.render(element)
  })
}

beforeEach(() => {
  resetCardFixture()
  titleRename.stubbed = false
  cardView.inlineHoverCard = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
})

describe('WorktreeCard affiliate list mode', () => {
  const affiliate: Partial<Worktree> = {
    id: 'repo-1::/repo/worktrees/affiliate',
    path: '/repo/worktrees/affiliate',
    displayName: 'Affiliate child',
    branch: 'refs/heads/affiliate-child',
    comment: 'read only',
    linkedGitLabMR: null,
    linkedGitLabIssue: null
  }
  const mountAffiliate = (overrides: Partial<Worktree> = {}): void =>
    mount(
      cardElement(
        { ...affiliate, ...overrides },
        { nativeDragEnabled: true, flushSurface: true, affiliateListMode: true }
      )
    )
  const dim = (): Element | null => container.querySelector('[data-worktree-sleeping-dim=""]')

  beforeEach(() => {
    titleRename.stubbed = true
    cardStore.worktreeCardProperties = ['status', 'comment']
  })

  it('keeps the card visual surface but disables mutating list interactions', () => {
    mountAffiliate()

    const surface = container.querySelector<HTMLElement>('[data-worktree-card-surface="true"]')
    const parentContent = container.querySelector<HTMLElement>(
      '[data-worktree-card-parent-content=""]'
    )
    expect(surface).not.toBeNull()
    expect(parentContent?.className).toContain('gap-0.5')
    expect(parentContent?.className).toContain('pl-0')
    const statusSlot = container.querySelector<HTMLElement>('[data-worktree-card-status-slot]')
    expect(statusSlot?.className).toContain('px-1')
    expect(container.querySelector('[data-testid="context-menu-wrapper"]')).toBeNull()
    expect(surface?.getAttribute('draggable')).toBe('false')
    expect(
      container.querySelector('[data-testid="inline-rename"]')?.getAttribute('data-disabled')
    ).toBe('true')

    act(() => {
      surface?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })

    expect(cardActions.openModal).not.toHaveBeenCalled()
    expect(cardActions.setRenamingWorktreeId).not.toHaveBeenCalled()
    expect(cardActions.updateWorktreeMeta).not.toHaveBeenCalled()

    act(() => {
      surface?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(cardActions.activateWorktreeFromSidebar).toHaveBeenCalledWith(affiliate.id, 'local')
  })

  it('still shows inline agent details in affiliate list mode', () => {
    cardStore.worktreeCardProperties = ['status', 'inline-agents']

    mountAffiliate()

    expect(container.querySelector('[data-worktree-agents=""]')).not.toBeNull()
  })

  it('dims the full card surface for sleeping workspaces in new card style', () => {
    cardView.sleeping = true
    cardStore.settings = { experimentalNewWorktreeCardStyle: true }

    mountAffiliate()

    expect(dim()).not.toBeNull()
    // Why pinned: the dim is a theme-token mix in main.css, not an opacity or filter
    // over the painted backdrop — those faded out on lighter surfaces and custom tints.
    expect(dim()?.getAttribute('class') ?? '').not.toContain('opacity-')
    expect(dim()?.getAttribute('class') ?? '').not.toContain('backdrop-')
  })

  it('keeps awake cards at full opacity in new card style', () => {
    cardStore.settings = { experimentalNewWorktreeCardStyle: true }

    mountAffiliate()

    expect(dim()).toBeNull()
  })

  it('keeps legacy sleeping cards undimmed', () => {
    cardView.sleeping = true

    mountAffiliate()

    expect(dim()).toBeNull()
  })

  it('keeps the unread badge rendered on a dimmed sleeping card', () => {
    cardView.sleeping = true
    cardStore.settings = { experimentalNewWorktreeCardStyle: true }

    mountAffiliate({ isUnread: true })

    // Why both: the dim marks the row as sleeping while the unread badge still
    // renders, so an unread sleeping row stays noticeable.
    expect(dim()).not.toBeNull()
    expect(container.querySelector('[data-worktree-unread-alert=""]')).not.toBeNull()
  })
})

describe('WorktreeCard hosted review refresh', () => {
  const worktree = {
    id: 'repo-1::/repo/worktrees/branch',
    path: '/repo/worktrees/branch',
    displayName: 'feature/branch',
    branch: 'feature/branch'
  }

  beforeEach(() => {
    vi.useFakeTimers()
    cardView.inlineHoverCard = false
    cardView.activityStatus = 'active'
    cardStore.settings = { experimentalNewWorktreeCardStyle: true }
    cacheHostedReview(null, { linkedReviewHintKey: '' }, 'local::repo-1::feature/branch')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('leaves repeating metadata reads to the central visible-review scheduler', async () => {
    mount(cardElement(worktree))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000)
    })
    expect(cardActions.fetchHostedReviewForBranch).not.toHaveBeenCalled()
  })

  it('does not poll hosted reviews when status and PR surfaces are hidden', () => {
    cardStore.worktreeCardProperties = []

    mount(cardElement(worktree))
    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect(cardActions.fetchHostedReviewForBranch).not.toHaveBeenCalled()
  })
})

function hoverRootContaining(selector: string): HTMLElement {
  const el = document.querySelector(selector)
  if (!el) {
    throw new Error(`No element matched ${selector}`)
  }
  const hoverRoot = el.closest('[data-hovercard-root]')
  if (!(hoverRoot instanceof HTMLElement)) {
    throw new Error(`No hover-card root ancestor for ${selector}`)
  }
  return hoverRoot
}

describe('WorktreeCard compact hover ownership', () => {
  beforeEach(() => {
    cardStore.worktreeCardProperties = ['status', 'ports']
    cardStore.settings = { compactWorktreeCards: true }
    cardView.activityStatus = 'active'
  })

  it('uses one full identity anchor for compact title, metadata, and live ports', () => {
    const overrides: Partial<Worktree> = {
      linkedItems: [
        {
          provider: 'github',
          type: 'pr',
          number: 57,
          title: 'Review',
          url: 'https://github.com/acme/quirky/pull/57'
        },
        {
          provider: 'linear',
          type: 'issue',
          number: 0,
          identifier: 'ENG-2',
          title: 'Task',
          url: 'https://linear.app/acme/issue/ENG-2/task'
        }
      ]
    }
    cardStore.workspacePortScan = makePortScan(makeWorktree(overrides))

    mount(cardElement(overrides))

    const titleRoot = hoverRootContaining('[data-worktree-title-inline-rename]')
    const portsRoot = hoverRootContaining('[aria-label="1 live port"]')
    const metadataRoot = hoverRootContaining('[aria-label="Workspace metadata"]')
    expect(titleRoot).toBe(portsRoot)
    expect(titleRoot).toBe(metadataRoot)
    expect(container.querySelectorAll('[data-hovercard-root]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-hover-card-content]')).toHaveLength(1)
    expect(
      container
        .querySelector('[data-worktree-card-hover-trigger]')
        ?.hasAttribute('data-hover-card-trigger')
    ).toBe(true)
    const open = cardView.hoverOpenChangeByRoot.get(titleRoot)
    act(() => {
      open?.(true)
    })
    expect(container.querySelectorAll('[data-open="true"]')).toHaveLength(1)
    act(() => {
      open?.(false)
      open?.(true)
    })
    expect(container.querySelectorAll('[data-open="true"]')).toHaveLength(1)
    expect(titleRoot.textContent).toContain('Reviews · 1')
    expect(titleRoot.textContent).toContain('Issues & tasks · 1')
    expect(titleRoot.textContent).toContain('58941')
  })
})
