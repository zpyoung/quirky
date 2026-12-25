import { afterEach, expect, it, vi } from 'vitest'
import { nativeSlot } from '../../../shared/plugins/plugin-manifest-fields'
import {
  attachPanelNavigation,
  navigatePluginPanel,
  PLUGIN_APPROVAL_SLOT
} from './plugin-panel-navigation'

const current = { tabId: 'notes', generation: 'approved' }

afterEach(() => {
  vi.useRealTimers()
})

it('delivers a cold open once to the selected tab and generation, then reuses its frame', () => {
  const stale = vi.fn()
  const send = vi.fn()
  const other = attachPanelNavigation({ ...current, tabId: 'other' }, stale)
  navigatePluginPanel(current, 'show')
  navigatePluginPanel(current, 'compose')
  const detach = attachPanelNavigation({ ...current, generation: 'expired' }, stale)
  const close = attachPanelNavigation(current, send)
  detach()
  navigatePluginPanel(current, 'show')
  expect(stale).not.toHaveBeenCalled()
  expect(send.mock.calls).toEqual([['compose'], ['show']])
  other()
  close()
  const reload = attachPanelNavigation(current, stale)
  expect(stale).not.toHaveBeenCalled()
  reload()
})

it('discards late navigation after a tab closes or fails to load', () => {
  vi.useFakeTimers()
  const send = vi.fn()
  const close = attachPanelNavigation(current, send)
  close()
  navigatePluginPanel(current, 'compose')
  vi.advanceTimersByTime(15000)
  const reload = attachPanelNavigation(current, send)
  expect(send).not.toHaveBeenCalled()
  reload()
})

it('never restores a selected folder into a replacement generation', () => {
  const send = vi.fn()
  navigatePluginPanel(current, { slotId: 'notebook.file', projectKey: 'folder:a' })
  const close = attachPanelNavigation({ ...current, generation: 'new' }, send)
  expect(send).not.toHaveBeenCalled()
  navigatePluginPanel({ ...current, generation: 'new' }, { slotId: 'notebook.settings' })
  expect(send.mock.calls).toEqual([[{ slotId: 'notebook.settings' }]])
  close()
})

it('reserves a slot id no manifest can declare for approvals', () => {
  expect(nativeSlot.shape.id.safeParse(PLUGIN_APPROVAL_SLOT).success).toBe(false)
})
