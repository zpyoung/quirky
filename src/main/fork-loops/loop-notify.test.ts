import { beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/constants'
import { deliverNativeNotification } from '../ipc/native-notification-delivery'
import { notifyLoop } from './loop-notify'

vi.mock('electron', () => ({ Notification: { isSupported: () => true } }))
vi.mock('../ipc/native-notification-delivery', () => ({ deliverNativeNotification: vi.fn() }))

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

beforeEach(() => vi.mocked(deliverNativeNotification).mockClear())

function requestFor(worktreeId: string) {
  const defaults = getDefaultSettings('/nonexistent/home')
  const settings = { ...defaults, notifications: { ...defaults.notifications, enabled: true } }
  const loop = { id: 'loop-1', name: 'nightly', worktreeId, paneKey: PANE_KEY }
  notifyLoop({ getSettings: () => settings }, loop, 'paused')
  return vi.mocked(deliverNativeNotification).mock.calls[0]?.[0]
}

it('names the pane in a folder workspace, where a click has no repository to open', () => {
  expect(requestFor('folder:notes')).toMatchObject({ paneKey: PANE_KEY })
})

it('leaves a click in a git worktree to open the worktree', () => {
  expect(requestFor('repo::/work/app')).not.toHaveProperty('paneKey')
})
