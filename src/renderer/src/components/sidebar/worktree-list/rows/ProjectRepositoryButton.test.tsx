// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ProjectWorkspaceUnavailableError } from '@/lib/open-project-repository'
import type { Repo } from '../../../../../../shared/repo-types'
import { ProjectRepositoryButton, ProjectRepositoryOpener } from './ProjectRepositoryButton'

const { store, reportFailure } = vi.hoisted(() => ({
  store: {
    sshConnectionStates: new Map<string, { status: string }>(),
    runtimeStatusByEnvironmentId: new Map()
  },
  reportFailure: vi.fn()
}))
vi.mock('@/store', () => ({
  useAppStore: (select: (state: typeof store) => unknown) => select(store)
}))
vi.mock('@/lib/open-project-repository', () => ({
  openProjectRepository: vi.fn(),
  ProjectWorkspaceUnavailableError: class extends Error {}
}))
vi.mock('sonner', () => ({ toast: { error: reportFailure } }))

const repo: Repo = {
  id: 'beacon',
  displayName: 'Beacon',
  path: '/projects/beacon',
  badgeColor: '#000000',
  addedAt: 0,
  repositoryHomepages: [
    { remoteName: 'origin', provider: 'github', url: 'https://github.com/zach/beacon' }
  ]
}
const open = vi.fn<(repo: Repo, url: string) => Promise<void>>()
const onHeaderEvent = vi.fn()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  open.mockReset().mockResolvedValue(undefined)
  reportFailure.mockClear()
  onHeaderEvent.mockClear()
  store.sshConnectionStates.clear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function render(project: Repo) {
  await act(async () => {
    root.render(
      <div
        onClick={onHeaderEvent}
        onPointerDown={onHeaderEvent}
        onKeyDown={onHeaderEvent}
        onDragStart={onHeaderEvent}
      >
        <TooltipProvider delayDuration={400}>
          <ProjectRepositoryOpener.Provider value={open}>
            <ProjectRepositoryButton repo={project} />
          </ProjectRepositoryOpener.Provider>
        </TooltipProvider>
      </div>
    )
  })
}

it.each<Partial<Repo>>([
  { repositoryHomepages: undefined },
  { repositoryHomepages: [] },
  { kind: 'folder' },
  { executionHostId: 'runtime:' },
  { executionHostId: 'runtime:unresolved-owner' },
  { executionHostId: 'local', connectionId: 'builder' },
  { executionHostId: 'ssh:builder', connectionId: 'another-builder' },
  { connectionId: ' ' },
  {
    repositoryHomepages: [
      ...repo.repositoryHomepages!,
      { remoteName: 'mirror', provider: 'github', url: 'https://token@github.com/zach/beacon' }
    ]
  }
])('omits the shortcut without a safe destination and owner: %j', async (change) => {
  await render({ ...repo, ...change })
  expect(container.querySelector('button')).toBeNull()
})

it('names the provider and address and activates without bubbling to the header', async () => {
  await render(repo)
  const button = container.querySelector('button')!
  expect(button.getAttribute('aria-label')).toMatch(/Open.*GitHub.*github\.com\/zach\/beacon/i)
  await act(async () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
    button.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }))
    // happy-dom does not synthesize native button clicks from key presses.
    button.click()
  })
  expect(open).toHaveBeenCalledExactlyOnceWith(repo, 'https://github.com/zach/beacon')
  expect(onHeaderEvent).not.toHaveBeenCalled()
})

it('keeps the saved shortcut for a paired server checkout on nested SSH', async () => {
  await render({ ...repo, executionHostId: 'runtime:server', connectionId: 'builder' })
  expect(container.querySelector('button')?.getAttribute('aria-label')).toContain('Last known:')
})

it('opens directly when two remotes name the same homepage', async () => {
  const project: Repo = {
    ...repo,
    repositoryHomepages: [
      { remoteName: 'mirror', provider: 'github', url: 'https://github.com/zach/beacon' },
      { remoteName: 'release', provider: 'github', url: 'https://github.com/zach/beacon/' }
    ]
  }
  await render(project)
  const button = container.querySelector('button')!
  expect(button.getAttribute('aria-label')).toContain('github.com/zach/beacon')
  await act(async () => button.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(project, 'https://github.com/zach/beacon')
})

it('shows the destination after 400 ms of mouse hover', async () => {
  vi.useFakeTimers()
  try {
    await render(repo)
    const button = container.querySelector('button')!
    await act(async () => {
      button.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
      await vi.advanceTimersByTimeAsync(399)
    })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      'github.com/zach/beacon'
    )
  } finally {
    vi.useRealTimers()
  }
})

it('explains when the project has no workspace', async () => {
  open.mockRejectedValueOnce(new ProjectWorkspaceUnavailableError())
  await render(repo)
  await act(async () => container.querySelector('button')!.click())
  expect(reportFailure).toHaveBeenCalledExactlyOnceWith('Project workspace unavailable.')
})

it('labels a disconnected SSH host’s address as last known and reports an error without leaking its details', async () => {
  store.sshConnectionStates.set('builder', { status: 'disconnected' })
  const project: Repo = { ...repo, executionHostId: 'ssh:builder' }
  open.mockRejectedValueOnce(new Error('https://secret@github.com/zach/beacon'))
  await render(project)
  const button = container.querySelector('button')!
  expect(button.getAttribute('aria-label')).toMatch(/Last known/i)
  await act(async () => button.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(project, 'https://github.com/zach/beacon')
  expect(reportFailure).toHaveBeenCalledExactlyOnceWith(
    'Workspace browser unavailable. Reconnect and try again.'
  )
})

it('opens the remote menu by keyboard and chooses only the selected destination', async () => {
  const project: Repo = {
    ...repo,
    repositoryHomepages: [
      { remoteName: 'mirror', provider: 'github', url: 'https://github.com/ops/beacon' },
      { remoteName: 'release', provider: 'gitlab', url: 'https://gitlab.com/team/beacon' }
    ]
  }
  await render(project)
  const trigger = container.querySelector('button')!
  await act(async () => {
    trigger.focus()
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
    )
  })
  expect(open).not.toHaveBeenCalled()
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const release = items.find((item) => item.textContent?.includes('release'))!
  expect(release.textContent).toContain('gitlab.com/team/beacon')
  await act(async () => release.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(project, 'https://gitlab.com/team/beacon')
  expect(onHeaderEvent).not.toHaveBeenCalled()
})
