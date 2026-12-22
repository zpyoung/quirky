import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installPluginViewFreezeRecovery,
  PLUGIN_VIEW_HANG_MS,
  setMountedPluginViews,
  turnOffPluginViews
} from './plugin-view-freeze-recovery'

const VIEWS = [
  { viewKey: 'lab.a/board', fingerprint: 'sha256-a' },
  { viewKey: 'lab.b/board', fingerprint: 'sha256-b' }
]

function harness() {
  const calls: string[] = []
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const contents = Object.assign(new EventEmitter(), {
    id: 7,
    forcefullyCrashRenderer: vi.fn(() => {
      calls.push('crash')
      contents.emit('render-process-gone', {}, { reason: 'killed' })
    })
  })
  const recovery = installPluginViewFreezeRecovery({
    window,
    contents,
    turnOff: (views, reason) => calls.push(`${reason}:${views.map((view) => view.viewKey).join()}`),
    isQuitting: () => false
  })
  return { calls, window, contents, recovery }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  setMountedPluginViews(7, [])
  vi.useRealTimers()
})

describe('plugin view freeze recovery', () => {
  it('turns every mounted view off before ending a hung renderer, and reloads once', () => {
    const h = harness()
    setMountedPluginViews(7, VIEWS)

    h.window.emit('unresponsive')
    vi.advanceTimersByTime(PLUGIN_VIEW_HANG_MS)

    expect(h.calls).toEqual(['froze:lab.a/board,lab.b/board', 'crash'])
    expect(h.recovery.isRestarting()).toBe(true)
    h.contents.emit('did-finish-load')
    expect(h.recovery.isRestarting()).toBe(false)
  })

  it.each([
    ['no plugin view is mounted', () => {}],
    ['the window recovers in time', (h: ReturnType<typeof harness>) => h.window.emit('responsive')],
    [
      'the window reloaded since the views were mounted',
      (h: ReturnType<typeof harness>) => h.contents.emit('did-navigate')
    ]
  ])('leaves a hang alone when %s', (name, then) => {
    const h = harness()
    if (name !== 'no plugin view is mounted') {
      setMountedPluginViews(7, VIEWS)
    }

    h.window.emit('unresponsive')
    then(h)
    vi.advanceTimersByTime(PLUGIN_VIEW_HANG_MS)

    expect(h.calls).toEqual([])
  })

  it('turns mounted views off when the renderer is lost, but not as the window closes', () => {
    const lost = harness()
    setMountedPluginViews(7, VIEWS)
    lost.contents.emit('render-process-gone', {}, { reason: 'oom' })
    expect(lost.calls).toEqual(['crashed-window:lab.a/board,lab.b/board'])

    const closing = harness()
    setMountedPluginViews(7, VIEWS)
    closing.window.emit('close', { defaultPrevented: false })
    closing.contents.emit('render-process-gone', {}, { reason: 'killed' })
    expect(closing.calls).toEqual([])
  })

  it('writes the views off to disk before returning', () => {
    const calls: unknown[] = []

    turnOffPluginViews(
      {
        getSettings: () => ({ pluginViewsOff: {} }),
        updateSettings: (updates) => calls.push(updates),
        flushOrThrow: () => calls.push('flushed')
      },
      VIEWS.slice(0, 1),
      'froze'
    )

    expect(calls).toEqual([
      { pluginViewsOff: { 'lab.a/board': { fingerprint: 'sha256-a', reason: 'froze' } } },
      'flushed'
    ])
  })
})
