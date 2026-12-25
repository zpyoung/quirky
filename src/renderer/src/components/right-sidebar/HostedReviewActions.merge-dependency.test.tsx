// @vitest-environment happy-dom
import type { ComponentProps, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { hostedReviewInfoFromGitHubPRInfo } from '../../../../shared/hosted-review-github'
import type { PRInfo } from '../../../../shared/github/pull-request-types'
import HostedReviewActions from './HostedReviewActions'

vi.mock('@/store', () => ({ useAppStore: () => false }))
vi.mock('./use-hosted-review-actions', () => ({
  useHostedReviewActions: () => ({
    merging: false,
    readying: false,
    stateUpdating: null,
    actionError: null
  })
}))
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) => (
    <div role="menuitem" aria-disabled={disabled === true}>
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => <hr />
}))

type Props = ComponentProps<typeof HostedReviewActions>
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked actions hook is the only reader of the repo.
const repo = { id: 'repo-1', path: '/repo' } as Props['repo']
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an open review reads only the worktree id.
const worktree = { id: 'worktree-1' } as Props['worktree']

const waiting: PRInfo = {
  number: 38,
  title: 'Dependent change',
  state: 'open',
  url: 'https://github.com/acme/widgets/pull/38',
  checksStatus: 'success',
  updatedAt: '2026-01-01T00:00:00Z',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  baseRefName: 'feature/parent',
  mergeDependency: { number: 37, headRefName: 'feature/parent' }
}

function render(pr: PRInfo): { primary: string; primaryDisabled: boolean; mergeItems: string[] } {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    <HostedReviewActions
      review={hostedReviewInfoFromGitHubPRInfo(pr)}
      githubPR={pr}
      repo={repo}
      worktree={worktree}
      onRefreshReview={vi.fn()}
    />
  )
  const primary = host.querySelector('button')
  return {
    primary: primary?.textContent ?? '',
    primaryDisabled: primary?.disabled === true,
    mergeItems: [...host.querySelectorAll('[role="menuitem"][aria-disabled="false"]')].map(
      (item) => item.textContent ?? ''
    )
  }
}

describe('HostedReviewActions for a PR that targets another open PR', () => {
  it('waits for the parent instead of offering a merge into its branch', () => {
    expect(render(waiting)).toEqual({
      primary: 'Waiting for #37',
      primaryDisabled: true,
      mergeItems: ['Close PR']
    })
  })

  it('keeps only the way out of auto-merge', () => {
    expect(render({ ...waiting, mergeQueueRequired: true }).primary).toBe('Waiting for #37')
    expect(render({ ...waiting, autoMergeEnabled: true }).primary).toBe('Disable auto-merge')
  })

  it('merges as before when the host sends no dependency', () => {
    const { mergeDependency: _dependency, ...olderHost } = waiting
    expect(render(olderHost)).toMatchObject({ primaryDisabled: false })
  })
})
