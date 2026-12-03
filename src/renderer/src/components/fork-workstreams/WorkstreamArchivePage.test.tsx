// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkstreamSummary } from '../../../../shared/fork-workstreams/workstream-types'
import { i18n } from '../../i18n/i18n'

const mocks = vi.hoisted(() => ({
  state: Object.fromEntries<unknown>([]),
  bridge: { list: vi.fn(), get: vi.fn(), reopen: vi.fn() },
  applyWorkstream: vi.fn(),
  setActiveView: vi.fn(),
  openWorkstreamHome: vi.fn(),
  revealInFileManager: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

vi.mock('../../fork-workstreams/workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => mocks.bridge
}))

vi.mock('@/lib/reveal-in-file-manager', () => ({
  revealInFileManager: mocks.revealInFileManager
}))

vi.mock('./workstream-home-navigation', () => ({
  openWorkstreamHome: mocks.openWorkstreamHome
}))

vi.mock('./WorkstreamBreadcrumb', () => ({
  workstreamRepoLabel: (identity: string | null) => identity?.split('/').pop() ?? null
}))

import WorkstreamArchivePage from './WorkstreamArchivePage'

function summary(id: string, name: string): WorkstreamSummary {
  return {
    id,
    name,
    tracker: null,
    archivedAt: '2026-11-21T12:00:00.000Z',
    rollup: { needsYou: 0, working: 0, done: 0 },
    liveWorkerCount: 0,
    home: { hostId: 'local', workspaceKey: `folder:${id}`, folderPath: `/ws/${id}` },
    orchestrator: { agentSessionId: null, state: 'stopped' }
  }
}

const mountedRoots: Root[] = []

function archivePage(): React.JSX.Element {
  return (
    <TooltipProvider>
      <WorkstreamArchivePage />
    </TooltipProvider>
  )
}

async function renderPage(): Promise<Root> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(archivePage())
  })
  return root
}

function buttonByText(text: string): HTMLButtonElement {
  const match = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.textContent?.trim() === text
  )
  if (!match) {
    throw new Error(`Button not found: ${text}`)
  }
  return match
}

function searchInput(): HTMLInputElement {
  const input = document.body.querySelector('input')
  if (!input) {
    throw new Error('Search input not found')
  }
  return input
}

describe('WorkstreamArchivePage', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    mocks.bridge.list.mockResolvedValue({
      workstreams: [summary('ws-1', 'ACME-377 refund webhooks')]
    })
    mocks.bridge.get.mockResolvedValue({
      workstream: { members: [{ repoIdentity: 'github.com/acme/api' }] },
      liveWorkerCount: 0
    })
    mocks.bridge.reopen.mockResolvedValue({
      workstream: { id: 'ws-1', home: summary('ws-1', 'x').home }
    })
    mocks.applyWorkstream.mockResolvedValue(undefined)
    mocks.state = {
      applyWorkstream: mocks.applyWorkstream,
      setActiveView: mocks.setActiveView,
      repos: []
    }
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('lists archived workstreams with their closed date and repos', async () => {
    await renderPage()

    await waitFor(() => expect(document.body.textContent).toContain('ACME-377 refund webhooks'))
    expect(mocks.bridge.list).toHaveBeenCalledWith({ archived: true })
    await waitFor(() => expect(document.body.textContent).toContain('api'))
    expect(document.body.textContent).toContain('Closed')
  })

  it('searches archived workstreams after the debounce', async () => {
    await renderPage()
    await waitFor(() => expect(document.body.textContent).toContain('ACME-377 refund webhooks'))
    vi.useFakeTimers()

    await act(async () => {
      fireEvent.change(searchInput(), { target: { value: 'refund' } })
    })
    expect(mocks.bridge.list).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(mocks.bridge.list).toHaveBeenLastCalledWith({ archived: true, query: 'refund' })
  })

  it('reopens a workstream and lands on its front door', async () => {
    await renderPage()
    await waitFor(() => expect(document.body.textContent).toContain('ACME-377 refund webhooks'))

    await act(async () => {
      fireEvent.click(buttonByText('Reopen'))
    })

    expect(mocks.bridge.reopen).toHaveBeenCalledWith({ id: 'ws-1' })
    expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ws-1', home: summary('ws-1', 'x').home })
    )
    expect(document.body.textContent).not.toContain('ACME-377 refund webhooks')
  })

  it('opens the workstream folder in the file manager', async () => {
    await renderPage()
    await waitFor(() => expect(document.body.textContent).toContain('ACME-377 refund webhooks'))

    await act(async () => {
      fireEvent.click(buttonByText('Open folder'))
    })

    expect(mocks.revealInFileManager).toHaveBeenCalledWith('/ws/ws-1', 'local')
  })

  it('shows the empty state when nothing is archived', async () => {
    mocks.bridge.list.mockResolvedValue({ workstreams: [] })
    await renderPage()

    await waitFor(() => expect(document.body.textContent).toContain('No closed workstreams'))
    expect(document.body.querySelector('input')).toBeNull()
  })

  it('refetches the archive when a workstream closes while the page is open', async () => {
    mocks.bridge.list.mockResolvedValue({ workstreams: [] })
    mocks.state = { ...mocks.state, workstreamsById: { 'ws-1': {} } }
    const root = await renderPage()
    await waitFor(() => expect(document.body.textContent).toContain('No closed workstreams'))

    mocks.bridge.list.mockResolvedValue({
      workstreams: [summary('ws-1', 'ACME-377 refund webhooks')]
    })
    mocks.state = { ...mocks.state, workstreamsById: {} }
    await act(async () => {
      root.render(archivePage())
    })

    await waitFor(() => expect(document.body.textContent).toContain('ACME-377 refund webhooks'))
    expect(mocks.bridge.list).toHaveBeenCalledTimes(2)
  })

  it('does not refetch when only a workstream record changes', async () => {
    mocks.state = { ...mocks.state, workstreamsById: { 'ws-1': { name: 'a' } } }
    const root = await renderPage()
    await waitFor(() => expect(document.body.textContent).toContain('ACME-377 refund webhooks'))

    mocks.state = { ...mocks.state, workstreamsById: { 'ws-1': { name: 'b' } } }
    await act(async () => {
      root.render(archivePage())
    })

    expect(mocks.bridge.list).toHaveBeenCalledTimes(1)
  })
})
