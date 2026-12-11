// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  ClosePreview,
  ClosePreviewMember
} from '../../../../shared/fork-workstreams/workstream-types'
import { i18n } from '../../i18n/i18n'

const mocks = vi.hoisted(() => ({
  state: Object.fromEntries<unknown>([]),
  bridge: { closePreview: vi.fn(), closeReviewed: vi.fn() },
  closeModal: vi.fn(),
  applyWorkstream: vi.fn(),
  setActiveView: vi.fn(),
  callRuntimeRpc: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state),
    { getState: () => mocks.state }
  )
}))

vi.mock('../../fork-workstreams/workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => mocks.bridge
}))

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))

vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess } }))

import CloseWorkstreamDialog from './CloseWorkstreamDialog'

function previewMember(
  key: `worktree:${string}`,
  overrides: Partial<ClosePreviewMember> & { ownership?: 'owned' | 'attached' } = {}
): ClosePreviewMember {
  const { ownership = 'owned', ...rest } = overrides
  return {
    member: {
      hostId: 'local',
      workspaceKey: key,
      ownership,
      repoIdentity: 'github.com/acme/api',
      branch: `branch-${key.slice('worktree:'.length)}`,
      addedAt: '2026-12-01T00:00:00.000Z',
      addedBy: 'orchestrator'
    },
    exists: true,
    dirtyFileCount: 0,
    unpushedCommitCount: 0,
    review: 'merged',
    preselectRemove: true,
    ...rest
  }
}

const mountedRoots: Root[] = []
const TOKEN = 'cedb85da-6af8-4a5e-9a43-000000000001'

function reviewed(members: ClosePreviewMember[]): ClosePreview {
  return {
    members,
    review: {
      version: 1,
      runtimeId: 'fixture-runtime',
      token: TOKEN,
      workstreamId: 'ws-1',
      workstreamName: 'ACME-412 checkout tax',
      removableWorkspaceKeys: members
        .filter((row) => row.member.ownership === 'owned')
        .map((row) => row.member.workspaceKey)
    }
  }
}

async function renderDialog(members: ClosePreviewMember[], legacy = false): Promise<void> {
  mocks.bridge.closePreview.mockResolvedValue(legacy ? { members } : reviewed(members))
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(
      <TooltipProvider>
        <CloseWorkstreamDialog />
      </TooltipProvider>
    )
  })
  await waitFor(() => expect(checkboxes().length).toBeGreaterThan(0))
}

function checkboxes(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="checkbox"]'))
}

function buttonByText(text: string | RegExp): HTMLButtonElement {
  const match = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) =>
      typeof text === 'string'
        ? button.textContent?.trim() === text
        : text.test(button.textContent ?? '')
  )
  if (!match) {
    throw new Error(`Button not found: ${String(text)}`)
  }
  return match
}

describe('CloseWorkstreamDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    mocks.applyWorkstream.mockResolvedValue(undefined)
    mocks.bridge.closeReviewed.mockResolvedValue({ workstream: {} })
    mocks.state = {
      modalData: { workstreamId: 'ws-1' },
      closeModal: mocks.closeModal,
      applyWorkstream: mocks.applyWorkstream,
      setActiveView: mocks.setActiveView,
      repos: [],
      worktreesByRepo: {},
      folderWorkspaces: [],
      workstreamsById: { 'ws-1': { name: 'ACME-412 checkout tax' } },
      workstreamOwnerEnvironmentById: {}
    }
  })

  afterEach(async () => {
    await act(async () => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('preselects members the preview marks for removal', async () => {
    await renderDialog([
      previewMember('worktree:a'),
      previewMember('worktree:b', { preselectRemove: false })
    ])

    expect(checkboxes().map((box) => box.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(document.body.textContent).toContain('Close ACME-412 checkout tax')
  })

  it('disables attached members and labels them Detach only', async () => {
    await renderDialog([
      previewMember('worktree:a'),
      previewMember('worktree:docs', { ownership: 'attached', preselectRemove: true })
    ])

    const [owned, attached] = checkboxes()
    expect(owned.disabled).toBe(false)
    expect(attached.disabled).toBe(true)
    expect(attached.getAttribute('aria-checked')).toBe('false')
    expect(document.body.textContent).toContain('Detach only')
  })

  it('warns on members with dirty files, unpushed commits or unknown state', async () => {
    await renderDialog([
      previewMember('worktree:safe'),
      previewMember('worktree:dirty', { dirtyFileCount: 2, preselectRemove: false }),
      previewMember('worktree:unknown', { unpushedCommitCount: 'unknown', preselectRemove: false })
    ])

    const warnings = document.body.querySelectorAll('[role="note"]')
    expect(warnings).toHaveLength(2)
    expect(warnings[0].textContent).toContain('This work exists only in this worktree')
    expect(document.body.textContent).toContain('2 modified files')
  })

  it('counts the checked members in the confirm label', async () => {
    await renderDialog([
      previewMember('worktree:a'),
      previewMember('worktree:b', { preselectRemove: false })
    ])
    expect(buttonByText(/and close/).textContent).toBe('Remove 1 and close')

    await act(async () => {
      fireEvent.click(checkboxes()[1])
    })
    expect(buttonByText(/and close/).textContent).toBe('Remove 2 and close')

    await act(async () => {
      fireEvent.click(checkboxes()[0])
      fireEvent.click(checkboxes()[1])
    })
    expect(buttonByText('Close workstream').textContent).toBe('Close workstream')
  })

  it('renders only explicit names and Git badges from the local owner preview', async () => {
    mocks.state = {
      ...mocks.state,
      worktreesByRepo: {
        repo: [{ id: 'repo::/fixture', repoId: 'repo', displayName: 'Catalog worktree' }]
      },
      folderWorkspaces: [{ id: 'docs', name: 'Catalog folder' }]
    }
    const docs = previewMember('worktree:repo::/fixture', {
      displayName: 'Owner worktree',
      repoLabel: 'Owner repository',
      ownership: 'attached'
    })
    const folder = previewMember('worktree:x', { ownership: 'attached' })
    folder.member.workspaceKey = 'folder:docs'
    await renderDialog([docs, folder])

    expect(document.body.textContent).toContain('Owner worktree')
    expect(document.body.textContent).toContain('Owner repository')
    expect(document.body.textContent).toContain('Workspace name unavailable')
    expect(document.body.textContent).not.toMatch(/Catalog|branch-repo|folder:docs/)
  })

  it('uses the destructive button only when worktrees will be removed', async () => {
    await renderDialog([previewMember('worktree:a')])
    expect(buttonByText('Remove 1 and close').className).toContain('bg-destructive')

    await act(async () => {
      fireEvent.click(checkboxes()[0])
    })
    expect(buttonByText('Close workstream').className).not.toContain('bg-destructive')
  })

  it('commits exactly the checked keys and opens the archive', async () => {
    await renderDialog([
      previewMember('worktree:a'),
      previewMember('worktree:b', { preselectRemove: false }),
      previewMember('worktree:docs', { ownership: 'attached' })
    ])

    await act(async () => {
      fireEvent.click(checkboxes()[0])
      fireEvent.click(checkboxes()[1])
    })
    await act(async () => {
      fireEvent.click(buttonByText('Remove 1 and close'))
    })

    expect(mocks.bridge.closeReviewed).toHaveBeenCalledWith({
      id: 'ws-1',
      removeWorkspaceKeys: ['worktree:b'],
      review: { runtimeId: 'fixture-runtime', token: TOKEN }
    })
    expect(mocks.closeModal).toHaveBeenCalled()
    expect(mocks.setActiveView).toHaveBeenCalledWith('workstreams-archive')
  })

  it('uses the paired host’s member labels and closes on its owner, off the local archive', async () => {
    mocks.state = {
      ...mocks.state,
      folderWorkspaces: [{ id: 'docs', name: 'Local docs' }],
      workstreamOwnerEnvironmentById: { 'ws-1': 'env-1' }
    }
    const remoteFolder = previewMember('worktree:b', {
      ownership: 'attached',
      displayName: 'Remote docs'
    })
    remoteFolder.member.workspaceKey = 'folder:docs'
    remoteFolder.member.branch = null
    mocks.callRuntimeRpc.mockImplementation((_target: unknown, method: string) =>
      Promise.resolve(
        method === 'workstream.closePreview'
          ? reviewed([
              previewMember('worktree:a', {
                displayName: 'Remote checkout',
                repoLabel: 'Remote checkout repo'
              }),
              remoteFolder
            ])
          : { workstream: {} }
      )
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mountedRoots.push(root)
    await act(async () => {
      root.render(
        <TooltipProvider>
          <CloseWorkstreamDialog />
        </TooltipProvider>
      )
    })
    await waitFor(() => expect(checkboxes().length).toBeGreaterThan(0))
    expect(document.body.textContent).toContain('Remote docs')
    expect(checkboxes()[0].getAttribute('aria-label')).toBe('Remove Remote checkout')
    expect(document.body.textContent).toContain('Remote checkout repo')
    expect(document.body.textContent).not.toContain('Local docs')

    await act(async () => {
      fireEvent.click(buttonByText('Remove 1 and close'))
    })

    const target = { kind: 'environment', environmentId: 'env-1' }
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
      target,
      'workstream.closePreview',
      { id: 'ws-1', reviewVersion: 1 },
      { timeoutMs: 60_000 }
    )
    // the host removes worktrees serially, so the reply budget covers one removal per key
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
      target,
      'workstream.closeReviewed',
      {
        id: 'ws-1',
        removeWorkspaceKeys: ['worktree:a'],
        review: { runtimeId: 'fixture-runtime', token: TOKEN }
      },
      expect.objectContaining({
        timeoutMs: 300_000,
        expectedEnvironmentRuntimeId: 'fixture-runtime'
      })
    )
    expect(mocks.bridge.closePreview).not.toHaveBeenCalled()
    expect(mocks.bridge.closeReviewed).not.toHaveBeenCalled()
    expect(mocks.closeModal).toHaveBeenCalled()
    expect(mocks.setActiveView).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Closed ACME-412 checkout tax')
  })

  it('shows an older owner’s preview but does not submit a legacy or unreviewed close', async () => {
    await renderDialog([previewMember('worktree:a', { displayName: 'Older checkout' })], true)

    expect(document.body.textContent).toContain('Older checkout')
    expect(document.body.textContent).toContain('Update the owning host')
    expect(checkboxes()[0].disabled).toBe(true)
    const confirm = buttonByText('Close workstream')
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(mocks.bridge.closeReviewed).not.toHaveBeenCalled()
  })

  it('leaves a lost acknowledgement unconfirmed and does not reuse the review', async () => {
    mocks.bridge.closeReviewed.mockRejectedValue(new Error('timed out'))
    await renderDialog([previewMember('worktree:a')])

    await act(async () => {
      fireEvent.click(buttonByText('Remove 1 and close'))
    })

    expect(document.body.textContent).toContain('The close was not confirmed')
    expect(buttonByText('Remove 1 and close').disabled).toBe(true)
    expect(mocks.applyWorkstream).not.toHaveBeenCalled()
    expect(mocks.closeModal).not.toHaveBeenCalled()
    expect(mocks.setActiveView).not.toHaveBeenCalled()
  })
})
