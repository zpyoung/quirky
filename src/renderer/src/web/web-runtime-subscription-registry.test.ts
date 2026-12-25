import { expect, it, vi } from 'vitest'
import { WebRuntimeSubscriptionRegistry } from './web-runtime-subscription-registry'

function dropAndReturn(method: string) {
  const sent = vi.fn(() => true)
  const onClose = vi.fn()
  const registry = new WebRuntimeSubscriptionRegistry({
    deviceToken: 'token',
    nextId: () => 'after-restart',
    sendEncrypted: sent
  })
  registry.subscriptions.set('before-restart', {
    id: 'before-restart',
    method,
    params: { pluginKey: 'quirky.pipelines' },
    callbacks: { onResponse: vi.fn(), onClose },
    needsReplay: false
  })
  registry.handleInterrupted()
  registry.replayInterrupted()
  return { sent, onClose, ids: [...registry.subscriptions.keys()] }
}

it("asks for a plugin panel's updates again after its host restarts", () => {
  const { sent, onClose, ids } = dropAndReturn('plugins.panelPushSubscribe')
  expect(onClose).not.toHaveBeenCalled()
  expect(sent).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      id: 'after-restart',
      method: 'plugins.panelPushSubscribe',
      params: { pluginKey: 'quirky.pipelines' }
    })
  )
  expect(ids).toEqual(['after-restart'])
})

it('ends a stream whose caller reopens it', () => {
  const { sent, onClose, ids } = dropAndReturn('session.tabs.subscribe')
  expect(onClose).toHaveBeenCalledOnce()
  expect(sent).not.toHaveBeenCalled()
  expect(ids).toEqual([])
})
