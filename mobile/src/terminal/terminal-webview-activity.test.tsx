import { expect, it, vi } from 'vitest'
import { act } from 'react-test-renderer'
import { mountHook } from '../test-support/mounted-react'
import { useTerminalWebViewController } from './use-terminal-webview-controller'

vi.mock('./terminal-webview-engine-error-state', () => ({
  useTerminalWebViewEngineErrorState: () => ({
    clearEngineError: vi.fn(),
    engineError: null,
    reportEngineError: vi.fn(),
    reportNativeEngineError: vi.fn()
  })
}))

function mountController(
  options: Parameters<typeof useTerminalWebViewController>[0],
  initialActive = false
) {
  const transport = { post: vi.fn(), pingsOnForegroundRecovery: () => false }
  const hook = mountHook(
    (interactionActive: boolean) =>
      useTerminalWebViewController({ ...options, interactionActive }, transport),
    initialActive
  )
  return { hook, post: transport.post }
}

it('restores the current activity policy before queued commands on readiness and reload', () => {
  const { hook, post } = mountController({})
  const receiveReady = () => act(() => hook.current.receive({ type: 'web-ready' }))
  const activity = (active: boolean) => ({ type: 'set-interaction-active', active })

  receiveReady()
  expect(post.mock.calls[0][0]).toMatchObject(activity(false))
  hook.rerender(true)
  expect(post.mock.lastCall?.[0]).toMatchObject(activity(true))
  act(() => hook.current.resetReadiness())
  hook.rerender(false)
  post.mockClear()
  receiveReady()
  expect(post.mock.calls[0][0]).toMatchObject(activity(false))
})

it('rejects bridge-delayed gestures while keeping query replies and readiness available', () => {
  const onTerminalInput = vi.fn(),
    onTerminalTap = vi.fn(),
    onFileTap = vi.fn(),
    onOpenUrl = vi.fn()
  const onTerminalQueryReply = vi.fn(),
    onWebReady = vi.fn()
  const { hook } = mountController({
    onTerminalInput,
    onTerminalTap,
    onFileTap,
    onOpenUrl,
    onTerminalQueryReply,
    onWebReady
  })
  const controller = hook.current

  controller.receive({ type: 'terminal-input', bytes: '\x1b[A' })
  controller.receive({ type: 'terminal-tap' })
  controller.receive({
    type: 'terminal-file-tap',
    candidates: [{ pathText: '/tmp/file', line: null, column: null }]
  })
  controller.receive({ type: 'open-url', url: 'https://example.com' })
  controller.receive({ type: 'terminal-data', bytes: '\x1b[0n' })
  act(() => controller.receive({ type: 'web-ready' }))
  for (const handler of [onTerminalInput, onTerminalTap, onFileTap, onOpenUrl]) {
    expect(handler).not.toHaveBeenCalled()
  }
  expect(onTerminalQueryReply).toHaveBeenCalledWith('\x1b[0n')
  expect(onWebReady).toHaveBeenCalledOnce()
})
