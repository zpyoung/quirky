// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as RuntimeRpcClientModule from '@/runtime/runtime-rpc-client'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/local-runtime-capabilities'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../../../../shared/host-runtime-capabilities'
import {
  resourceViewOwnerHost,
  VIEW,
  VIEW_TITLE
} from '../../../../shared/plugins/resource-view-owner-host.test-fixture'

const { runtime, REMOTE } = vi.hoisted(() => {
  const REMOTE: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
  const runtime: {
    target: RuntimeClientTarget
    isSupported: boolean
    answer: (method: string, params: unknown) => unknown
  } = { target: REMOTE, isSupported: true, answer: () => null }
  return { runtime, REMOTE }
})
const { offerCapture, reviewers } = vi.hoisted(() => {
  const plugin = { projectScopes: ['folder:alpha'], tabKey: 'panel' }
  return {
    offerCapture: vi.fn(),
    reviewers: [
      { ...plugin, pluginKey: 'lab.library', title: 'Library', recordsFrom: ['lab.run-history'] },
      { ...plugin, pluginKey: 'lab.notes', title: 'Notes', recordsFrom: ['lab.tracker'] }
    ]
  }
})
vi.mock('@/runtime/use-worktree-runtime-target', () => ({
  useWorktreeProjectTarget: () => runtime.target
}))
vi.mock('@/lib/plugin-capture-offer', () => ({
  offerCapture,
  captureWorkspaceId: (workspace: string) => workspace,
  useWorkspaceCaptureReviewers: (workspace: string | null) => (workspace ? reviewers : [])
}))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcClientModule>()),
  runtimeEnvironmentSupportsCapability: async () => runtime.isSupported,
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) =>
    runtime.answer(method, params)
}))

import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { ResourceViewPanel } from './ResourceViewPanel'
import SavedViewsDialog from './SavedViewsDialog'

const PROJECT = 'folder:alpha'
const LOCAL: RuntimeClientTarget = { kind: 'local' }
let host: ReturnType<typeof resourceViewOwnerHost>
let container: HTMLDivElement
let root: Root

const shown = () => document.body.textContent ?? ''
const buttons = (text: string) =>
  [...document.body.querySelectorAll('button')].filter((button) =>
    button.textContent?.includes(text)
  )
/** Lets the host answer before going on. */
const settle = (step: () => void) =>
  act(async () => {
    step()
    await vi.advanceTimersByTimeAsync(0)
  })
const render = (element: React.JSX.Element) => settle(() => root.render(element))
const openDialog = () => render(<SavedViewsDialog />)
const press = (text: string) => settle(() => buttons(text)[0]?.click())
const later = () => act(async () => vi.advanceTimersByTimeAsync(15_000))
const decisions = () =>
  host.requested.filter(({ method }) => method === 'plugins.resourceViews.decide')

beforeEach(() => {
  vi.useFakeTimers()
  host = resourceViewOwnerHost()
  runtime.target = REMOTE
  runtime.isSupported = true
  runtime.answer = host.answer
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ activeModal: 'saved-views', modalData: { worktreeId: PROJECT } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  setLocalRuntimeCapabilitiesForTests(null)
  vi.useRealTimers()
})

it('saves a proposal only when the owner says so, then drops a revoked field and removes it', async () => {
  await openDialog()
  expect(shown()).toContain('Waiting for your review')
  await press(VIEW_TITLE)
  for (const text of ['Nothing is saved yet', '$1.20', '1 / 2', 'Review', 'run-delivery']) {
    expect(shown()).toContain(text)
  }
  expect(decisions()).toEqual([])
  await press('Save view')
  expect(decisions()).toEqual([
    {
      method: 'plugins.resourceViews.decide',
      params: { workspace: PROJECT, viewId: VIEW, token: 'review-1', decision: 'save' }
    }
  ])
  expect(shown()).toContain('Saved for this project.')
  expect(shown()).toContain('Version 1')

  await press(VIEW_TITLE)
  expect(shown()).toContain('$1.20')
  host.state.isRevoked = true
  await later()
  expect(shown()).not.toContain('$1.20')
  expect(shown()).toContain('Not permitted any more: cost.micros, cost.currency, cost.quality')
  expect(shown()).toContain('1 / 2')

  await press('Remove view')
  expect(host.state.revision).toBe(1)
  expect(document.activeElement).toBe(buttons('Remove view')[0])
  await press('Remove view')
  expect(shown()).toContain('Removed. Its runs, chat and plugins are unchanged.')
  expect(shown()).toContain('No views yet.')
})

it('keeps a proposal that changed since it was opened, and blocks one that isn’t permitted', async () => {
  await openDialog()
  await press(VIEW_TITLE)
  host.state.token = 'review-2'
  await press('Save view')
  expect(shown()).toContain('It changed since you opened it.')
  expect(host.state.revision).toBeNull()

  host.state.canSave = false
  await later()
  expect(buttons('Save view')[0]?.disabled).toBe(true)
  await press('Decline')
  expect(shown()).toContain('Declined. Nothing was saved.')
  expect(decisions().at(-1)?.params).toMatchObject({ token: 'review-2', decision: 'decline' })
})

it('offers a saved view of this Mac, and never a proposal, to a plugin that takes it', async () => {
  const openInApp = () =>
    render(
      <TooltipProvider>
        <SavedViewsDialog />
      </TooltipProvider>
    )
  const named = (label: string) =>
    document.body.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)
  runtime.target = LOCAL
  setLocalRuntimeCapabilitiesForTests([PLUGIN_RESOURCE_VIEWS_CAPABILITY])
  await openInApp()
  await press(VIEW_TITLE)
  expect(shown()).toContain('Nothing is saved yet')
  expect(named('Library')).toHaveLength(0)
  await press('Save view')
  await press(VIEW_TITLE)
  expect(named('Notes')).toHaveLength(0)
  await settle(() => named('Library')[0]?.click())
  const [library] = reviewers
  expect(offerCapture.mock.calls).toEqual([
    [
      library,
      {
        title: VIEW_TITLE,
        workspaceId: PROJECT,
        source: {
          kind: 'record',
          pluginKey: 'lab.run-history',
          type: 'view',
          id: VIEW,
          revision: '1'
        }
      }
    ]
  ])

  runtime.target = REMOTE
  await openInApp()
  expect(buttons('Remove view')).toHaveLength(1)
  expect(named('Library')).toHaveLength(0)
})

it('starts at the saved view that a reference names, and goes back to the list', async () => {
  host.state.revision = 1
  useAppStore.setState({ modalData: { worktreeId: PROJECT, viewId: VIEW } })
  await openDialog()
  await settle(() => {})
  expect(shown()).toContain('$1.20')
  expect(shown()).not.toContain('Nothing is saved yet')
  expect(buttons('Remove view')).toHaveLength(1)
  await press('All views')
  expect(buttons(VIEW_TITLE)).toHaveLength(2)
})

it('shows in its chat what waits, and then what was saved', async () => {
  const place = { projectKey: PROJECT }
  const target = { kind: 'environment', environmentId: 'env-1' } as const
  await render(<ResourceViewPanel target={target} place={place} viewId={VIEW} shows="latest" />)
  await press('Save view')
  expect(shown()).toContain('Saved view, version 1, proposed through Run History')
  expect(buttons('Save view')).toEqual([])
})

it('shows nothing it can’t check, and asks an older host for nothing', async () => {
  await openDialog()
  runtime.answer = () => {
    throw new Error('offline')
  }
  await later()
  expect(shown()).not.toContain(VIEW_TITLE)
  expect(shown()).toContain('nothing is shown')

  host.requested.length = 0
  runtime.answer = host.answer
  runtime.isSupported = false
  await later()
  expect(shown()).toContain('Update Quirky on the computer to use saved views.')
  expect(host.requested).toEqual([])
})
