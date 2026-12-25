// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

type Slot = (target: { slotId: string; projectKey?: string }) => void
const panel = vi.hoisted(() => ({ slot: undefined as Slot | undefined }))

// the tracker's project box is what matters here, so every issue read fails quietly
vi.mock('@quirky/plugin-sdk/panel', () => ({
  captureDestination: async () => null,
  offerCapture: vi.fn(),
  closePanel: vi.fn(),
  onPanelCommand: vi.fn(),
  onPanelSlot: (handler: Slot) => {
    panel.slot = handler
  },
  registerView: vi.fn(),
  invoke: async (id: string) =>
    id === 'panel.projects'
      ? {
          ready: true,
          owner: true,
          groups: [],
          projects: [
            { key: 'project:group-chat', name: 'workday-group-chat', groups: [], workspaces: [] },
            { key: 'project:pando', name: 'workday-pando', groups: [], workspaces: [] }
          ]
        }
      : { ok: false, message: 'issue reads are not part of this test' }
}))

it('keeps the project picked in Issues when the bottom bar opens it from another project', async () => {
  const page = readFileSync(join(import.meta.dirname, 'tracker.html'), 'utf8')
  document.body.innerHTML = page.replace(/<!--[^]*?-->/g, '')
  await import('./tracker.js')
  const scope = document.querySelector<HTMLSelectElement>('#scope')!
  const main = document.querySelector('main')!
  const settled = () =>
    vi.waitFor(() => {
      expect(main.hasAttribute('aria-busy')).toBe(false)
      expect(scope.options.length).toBeGreaterThan(0)
    })
  await settled()

  // with nothing picked yet, the bottom bar opens the worktree's project
  panel.slot!({ slotId: 'issues.status', projectKey: 'project:group-chat' })
  await vi.waitFor(() => expect(scope.value).toBe('project:group-chat'))
  await settled()

  scope.value = 'project:pando'
  scope.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(scope.value).toBe('project:pando'))
  await settled()

  panel.slot!({ slotId: 'issues.status', projectKey: 'project:group-chat' })
  await settled()
  expect(scope.value).toBe('project:pando')
  expect(scope.selectedOptions[0]?.textContent).toBe('workday-pando')

  // the worktree's own Issues entry still means that worktree's project
  panel.slot!({ slotId: 'issues.workspace', projectKey: 'project:group-chat' })
  await vi.waitFor(() => expect(scope.value).toBe('project:group-chat'))
})
