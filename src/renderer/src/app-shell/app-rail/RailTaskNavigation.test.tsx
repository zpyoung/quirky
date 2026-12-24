// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { applyWorktreeNavViewEntry } from '@/lib/worktree-nav-view-history-replay'
import { setWorktreeNavViewActivator } from '@/store/slices/worktree-nav-history'
import type { GitHubWorkItem } from '../../../../shared/github/work-item-types'
import { AppRailShell } from './AppRailShell'
import { RailWindowBar } from './RailWindowBar'
import { getBuiltinRailPages, getBuiltinRailTools } from './rail-items'
import {
  closeDesktopRailPage,
  publishDesktopDockSlots,
  selectDesktopRailPage,
  selectedRailPage
} from './desktop-dock-navigation'

vi.mock('@/components/needs-you/NeedsYouTitlebarCount', () => ({
  NeedsYouTitlebarCount: () => null
}))
vi.mock('./WindowWorkspacePickers', () => ({ WindowWorkspacePickers: () => null }))
vi.mock('@/components/tab-bar/QuickLaunchButton', () => ({
  QuickLaunchAgentMenuItems: () => null
}))

const mergedPullRequests: GitHubWorkItem[] = [
  { number: 37, repo: 'workday-digest-web' },
  { number: 34, repo: 'workday-digest-service' },
  { number: 36, repo: 'workday-digest-web' },
  { number: 33, repo: 'workday-digest-service' }
].map<GitHubWorkItem>(({ number, repo }) => ({
  id: `${repo}-${number}`,
  type: 'pr',
  number,
  title: `#${number} was merged`,
  state: 'merged',
  url: `https://github.com/zpyoung/${repo}/pull/${number}`,
  labels: [],
  updatedAt: '2026-12-23T20:15:43.000Z',
  author: 'zpyoung',
  repoId: repo
}))

function NavigationChrome() {
  const view = useAppStore((state) => state.activeView)
  return (
    <TooltipProvider>
      <AppRailShell
        workspace={{ kind: 'git', ssh: false, aggregate: false }}
        tools={getBuiltinRailTools()}
        pages={getBuiltinRailPages()}
        activePage={selectedRailPage(view, undefined)}
        pageOpen={view !== 'terminal'}
        onBackToWorkspace={closeDesktopRailPage}
        onSelectRailPage={selectDesktopRailPage}
        onOpenToolPage={() => {}}
        onVisibleToolsChange={publishDesktopDockSlots}
        renderTool={() => null}
        windowBar={() => (
          <RailWindowBar
            pageOpen={view !== 'terminal'}
            returnToWorkspace={closeDesktopRailPage}
            needsYouOpen={false}
            toggleNeedsYou={() => {}}
          />
        )}
        center={null}
        page={null}
        account={null}
      />
    </TooltipProvider>
  )
}

const initialState = useAppStore.getState()

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1000)
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: null,
    repos: [],
    worktreeNavHistory: [],
    worktreeNavHistoryIndex: -1,
    taskPageData: {},
    githubTaskDrawerWorkItem: null,
    taskResumeState: { githubItemsQuery: 'is:pr is:merged', githubMode: 'items' },
    taskListPosition: { contextKey: 'merged-pull-requests', page: 2, scrollTop: 640 }
  })
  setWorktreeNavViewActivator(applyWorktreeNavViewEntry)
  useAppStore.getState().openTaskPage({ taskSource: 'github' })
})

afterEach(() => {
  cleanup()
  setWorktreeNavViewActivator(null)
  useAppStore.setState(initialState, true)
  vi.restoreAllMocks()
})

describe('I wanted to read four pull requests in a row and gave up after the first.', () => {
  it.each(['Tasks', 'Go back'])('%s returns every merged pull request to the list', (button) => {
    render(<NavigationChrome />)
    const resume = useAppStore.getState().taskResumeState
    const position = useAppStore.getState().taskListPosition

    for (const workItem of mergedPullRequests) {
      act(() => {
        useAppStore.getState().openTaskPage({
          taskSource: 'github',
          openGitHubWorkItem: workItem
        })
        useAppStore.getState().setGithubTaskDrawerWorkItem(workItem)
      })
      expect(useAppStore.getState().taskPageData.openGitHubWorkItem).toEqual(workItem)

      fireEvent.click(screen.getByRole('button', { name: button }))

      const state = useAppStore.getState()
      expect(state.activeView).toBe('tasks')
      expect(state.taskPageData.openGitHubWorkItem).toBeUndefined()
      expect(state.githubTaskDrawerWorkItem).toBeNull()
      expect(state.taskResumeState).toEqual(resume)
      expect(state.taskListPosition).toEqual(position)
      expect(state.worktreeNavHistory[state.worktreeNavHistoryIndex]).toBe('tasks')
    }
  })

  it('can go forward to the merged pull request after going back to the list', () => {
    const workItem = mergedPullRequests[0]
    useAppStore.getState().openTaskPage({ taskSource: 'github', openGitHubWorkItem: workItem })
    render(<NavigationChrome />)

    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Go forward' }))

    expect(useAppStore.getState().activeView).toBe('tasks')
    expect(useAppStore.getState().taskPageData.openGitHubWorkItem).toEqual(workItem)
  })

  it('still toggles the Tasks list back to the workspace', () => {
    render(<NavigationChrome />)

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }))

    expect(useAppStore.getState().activeView).toBe('terminal')
  })

  it('still reveals a workspace tool directly from a pull request', () => {
    useAppStore.getState().openTaskPage({
      taskSource: 'github',
      openGitHubWorkItem: mergedPullRequests[0]
    })
    render(<NavigationChrome />)

    fireEvent.click(screen.getByRole('button', { name: 'Worktrees' }))

    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(Object.values(useAppStore.getState().desktopDockSlots ?? {})).toContain('worktrees')
  })
})
