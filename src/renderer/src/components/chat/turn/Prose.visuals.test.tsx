// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'

import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callRuntimeRpc = vi.fn()
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpc(...args)
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import { clearDirectiveVisualCacheForTests } from '../visuals/directive-visual-read-client'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'
import { Prose } from './Prose'

const LINE = '::quirky-visual{file="usage.html" title="Usage"}'

const env: ChatTurnEnv = {
  sessionId: 'session-alpha',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: vi.fn(),
  cancelAsk: vi.fn(),
  markdown: { assets: undefined, onOpenLink: vi.fn() },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  worktreeId: 'wt-1',
  hostServesV1ChatMethods: true
}

function reply(text: string, streaming = false): React.JSX.Element {
  return (
    <TooltipProvider>
      <ChatTurnEnvContext.Provider value={env}>
        <Prose text={text} streaming={streaming} />
      </ChatTurnEnvContext.Provider>
    </TooltipProvider>
  )
}

// every visual is in view at once, so each mounts as soon as it is observed
class InViewObserver {
  constructor(private readonly callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
  observe(target: Element): void {
    this.callback([{ target, isIntersecting: true }])
  }
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', InViewObserver)
  clearDirectiveVisualCacheForTests()
  callRuntimeRpc.mockReset()
  callRuntimeRpc.mockResolvedValue({ ok: true, revision: 'r1', html: '<p>v</p>', path: '/v' })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Prose visuals', () => {
  it('draws a directive line as a frame and hides the line', async () => {
    const { container } = render(reply(`Intro\n\n${LINE}\n\nOutro`))
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull())
    expect(container).not.toHaveTextContent('::quirky-visual')
    expect(container).toHaveTextContent('Outro')
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      env.target,
      'agentSession.readVisual',
      expect.objectContaining({ sessionId: 'session-alpha', file: 'usage.html' }),
      expect.any(Object)
    )
  })

  it('holds back an unfinished directive at the end of a streaming reply', () => {
    const text = 'Here it is:\n::quirky-visual{file="usa'
    const { container, rerender } = render(reply(text, true))
    expect(container).toHaveTextContent('Here it is:')
    expect(container).not.toHaveTextContent('::quirky-visual')
    rerender(reply(text))
    expect(container).toHaveTextContent('::quirky-visual{file="usa')
  })

  it('shows one muted line when the host refuses the file', async () => {
    callRuntimeRpc.mockResolvedValue({ ok: false, error: 'outside_folder' })
    const { container } = render(reply(LINE))
    await waitFor(() => expect(container).toHaveTextContent('Visualization unavailable'))
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('shows unavailable when the host does not know the method', async () => {
    callRuntimeRpc.mockRejectedValue(new Error('method_not_found'))
    const { container } = render(reply(LINE))
    await waitFor(() => expect(container).toHaveTextContent('Visualization unavailable'))
  })

  it('keeps a mounted frame while the rest of the reply streams in', async () => {
    const { container, rerender } = render(reply(`Intro\n\n${LINE}\n\nMore`, true))
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull())
    const frame = container.querySelector('iframe')
    rerender(reply(`Intro\n\n${LINE}\n\nMore text arriving now`, true))
    expect(container.querySelector('iframe')).toBe(frame)
    expect(container).toHaveTextContent('More text arriving now')
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
  })
})
