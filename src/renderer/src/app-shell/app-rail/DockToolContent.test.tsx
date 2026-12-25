// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { attachPanelNavigation } from '@/lib/plugin-panel-navigation'
import { DockToolContent } from './DockToolContent'

const { invoke, receiveSlot } = vi.hoisted(() => ({
  invoke: vi.fn(),
  receiveSlot: { current: (_target: unknown): void => undefined }
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke,
  captureDestination: async () => null,
  offerCapture: vi.fn(),
  closePanel: vi.fn(),
  onPanelCommand: vi.fn(),
  onPanelSlot: (handler: (target: unknown) => void) => {
    receiveSlot.current = handler
  },
  registerView: vi.fn()
}))
vi.mock('@/store', () => ({ useAppStore: () => null }))
vi.mock('@/components/Sidebar', () => ({ default: () => null }))
vi.mock('@/components/right-sidebar/right-sidebar-panel-content', () => ({
  RightSidebarPanelContent: () => null
}))

it('keeps WRK2-22 open and Start work focused when a dock badge disappears and returns', async () => {
  vi.useFakeTimers()
  const source = '../../../../../plugins/issues/src/ui/'
  document.documentElement.lang = 'en'
  document.body.innerHTML = readFileSync('plugins/issues/src/ui/tracker.html', 'utf8')
  const projects = [
    { key: 'folder:workday-digest-service', name: 'workday-digest-service', groups: [] },
    { key: 'folder:workday-digest-web', name: 'workday-digest-web', groups: [] }
  ]
  const issue = {
    uid: 'wrk2-22',
    id: 'WRK2-22',
    title: 'Digest opens with the one decision that costs most to delay until tomorrow',
    description:
      'Agreed by Claude and Codex in the Roundtable chat "What next for Roundtable", when the user asked what one thing their morning digest probably does not tell them. The digest should open with the one decision waiting on them that costs the most if left until tomorrow: who needs it, what they need, and what waiting would cost. Do not start yet: the user asked only to keep it as an issue. It will likely involve workday-digest-web too.',
    status: 'triage',
    kind: 'idea',
    priority: 'none',
    filedBy: { kind: 'agent', tool: 'avatar' },
    createdAt: Date.parse('2026-12-23T18:58:41'),
    revision: 1,
    labels: [],
    relations: [],
    linkedWork: []
  }
  const items = [
    {
      ...issue,
      uid: 'wrk2-23',
      id: 'WRK2-23',
      kind: 'bug',
      title:
        "Long notes: never cut my text off quietly; allow longer notes and show what's left near the limit"
    },
    issue,
    {
      ...issue,
      uid: 'wrk2-21',
      id: 'WRK2-21',
      kind: 'task',
      title: 'Put my own short label on a change, and show only the changes with one label'
    }
  ]
  invoke.mockImplementation(async (command, args) => {
    if (command === 'panel.projects') {
      return { ready: true, owner: true, projects, groups: [] }
    }
    const responses = {
      summary: { perProject: [{ openCount: 3, triageCount: 3 }] },
      inbox: { items: args.projectKey === projects[0].key ? items : [] },
      views: [],
      show: { issue, activity: [] },
      labels: [],
      'workflow.runs.list': { runs: [] }
    }
    if (!Object.hasOwn(responses, args.name)) {
      throw new Error(`Unexpected panel action: ${args.name}`)
    }
    return { ok: true, value: Reflect.get(responses, args.name) }
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const id = 'plugin:quirky.issues/tracker'
  const target = { generation: 'approved', projectKey: projects[0].key, slotId: 'issues.status' }
  const detach = attachPanelNavigation(
    { tabId: `dock:${id}`, generation: target.generation },
    (command) => receiveSlot.current(command)
  )
  const render = async (next: typeof target | undefined, visible = true) => {
    await act(async () => {
      root.render(
        <DockToolContent
          id={id}
          visible={visible}
          target={next}
          scrollOffsetRef={{ current: 0 }}
          scrollAnchorRef={{ current: null }}
        />
      )
    })
    await vi.waitFor(() => {
      expect(document.querySelector('main')?.hasAttribute('aria-busy')).toBe(false)
    })
  }
  const detail = () => document.querySelector('.detail-pane h1')
  const start = () =>
    Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Start work…'
    )
  try {
    await vi.importActual(`${source}tracker.js`)
    await render(target)
    const row = document.querySelector<HTMLButtonElement>('[data-id="WRK2-22"]')
    expect(row).not.toBeNull()
    row?.click()
    await vi.waitFor(() => expect(detail()?.textContent).toContain(issue.title))
    const heading = detail()
    const startWork = start()
    expect(startWork).toBeDefined()
    startWork?.focus()

    await render(undefined)
    await render({ ...target })
    await vi.advanceTimersByTimeAsync(10000)
    expect(detail()).toBe(heading)
    expect(start()).toBe(startWork)
    expect(document.activeElement).toBe(startWork)

    await render({ ...target, projectKey: projects[1].key })
    expect(detail()).toBe(heading)
    expect(document.querySelector<HTMLSelectElement>('#scope')?.value).toBe(projects[0].key)

    await render({ ...target, projectKey: projects[1].key, slotId: 'issues.workspace' })
    expect(detail()).toBeNull()
    expect(document.querySelector<HTMLSelectElement>('#scope')?.value).toBe(projects[1].key)
    expect(document.querySelector('#view')?.textContent).toContain('No issues here.')

    const back = { ...target, slotId: 'issues.workspace' }
    await render(back, false)
    await render(back)
    expect(document.querySelector('[data-id="WRK2-22"]')).not.toBeNull()
  } finally {
    detach()
    await act(async () => root.unmount())
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  }
})
