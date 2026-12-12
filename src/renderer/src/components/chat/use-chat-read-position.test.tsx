// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useChatReadPosition } from './use-chat-read-position'

const client = vi.hoisted(() => ({
  readStructuredAgentSessionReadPosition: vi.fn(),
  markStructuredAgentSessionRead: vi.fn()
}))
vi.mock('@/runtime/structured-agent-session-client', () => client)

const contact = vi.hoisted(() => ({ listeners: new Set<() => void>() }))
vi.mock('@/runtime/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (_environmentId: string, listener: () => void) => {
    contact.listeners.add(listener)
    return () => contact.listeners.delete(listener)
  }
}))

const localCapabilities = vi.hoisted(() => ({ listeners: new Set<() => void>() }))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  subscribeLocalRuntimeCapabilitiesKnown: (listener: () => void) => {
    localCapabilities.listeners.add(listener)
    return () => localCapabilities.listeners.delete(listener)
  }
}))

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const SERVER: RuntimeClientTarget = { kind: 'environment', environmentId: 'server-1' }

async function regainContact(): Promise<void> {
  await act(async () => contact.listeners.forEach((listener) => listener()))
  await act(async () => {})
}

const reply: AgentJournalRenderItem = {
  itemId: 'a1',
  revision: 1,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] },
  sequence: 1,
  observedAt: 1_000
}

function rect(top: number, bottom: number): DOMRect {
  return new DOMRect(0, top, 400, bottom - top)
}

let scroller: HTMLDivElement

beforeEach(() => {
  client.readStructuredAgentSessionReadPosition.mockResolvedValue({ position: null })
  client.markStructuredAgentSessionRead.mockResolvedValue({ position: null })
  // happy-dom lays nothing out: the list is shown and the reply's end sits inside it
  // SAFETY: the hook reads only the list's length, so an array stands in for a DOMRectList
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([rect(0, 400)] as never)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.hasAttribute('data-chat-reply-item') ? rect(50, 100) : rect(0, 400)
  })
  scroller = document.createElement('div')
  scroller.innerHTML = '<div data-chat-reply-item="a1"></div>'
  document.body.append(scroller)
})

afterEach(() => {
  cleanup()
  scroller.remove()
  vi.restoreAllMocks()
  client.markStructuredAgentSessionRead.mockReset()
  client.readStructuredAgentSessionReadPosition.mockReset()
  contact.listeners.clear()
  localCapabilities.listeners.clear()
})

async function openOn(epoch: string, target: RuntimeClientTarget = LOCAL) {
  const view = renderHook(
    (props: { epoch: string | null }) =>
      useChatReadPosition({
        target,
        sessionId: 'session-1',
        epoch: props.epoch,
        journalItems: [reply],
        hasOlder: false,
        scroller: { current: scroller }
      }),
    { initialProps: { epoch: epoch as string | null } }
  )
  await act(async () => {})
  return view
}

const wroteFor = (epoch: string) =>
  client.markStructuredAgentSessionRead.mock.calls.filter(
    ([, , position]) => position.epoch === epoch
  )

describe('useChatReadPosition', () => {
  it("drops the replaced epoch's waiting write instead of sending it", async () => {
    const view = await openOn('epoch-1')
    view.rerender({ epoch: 'epoch-2' })
    await act(async () => {})
    expect(wroteFor('epoch-1')).toEqual([])
  })

  it('drops the waiting write when the host stops naming an epoch', async () => {
    const view = await openOn('epoch-1')
    view.rerender({ epoch: null })
    await act(async () => {})
    expect(client.markStructuredAgentSessionRead).not.toHaveBeenCalled()
  })

  it('still sends what waits when the reader leaves the chat', async () => {
    const view = await openOn('epoch-1')
    view.unmount()
    await act(async () => {})
    expect(wroteFor('epoch-1')).toEqual([
      [LOCAL, 'session-1', { epoch: 'epoch-1', itemId: 'a1', position: { sequence: 1, index: 0 } }]
    ])
  })

  it('asks a server again when contact returns after the opening read failed', async () => {
    client.readStructuredAgentSessionReadPosition.mockRejectedValueOnce(new Error('timed out'))
    const view = await openOn('epoch-1', SERVER)
    expect(client.readStructuredAgentSessionReadPosition).toHaveBeenCalledTimes(1)

    await regainContact()
    expect(client.readStructuredAgentSessionReadPosition).toHaveBeenCalledTimes(2)
    // the recovered visit tracks the reply it showed, so leaving sends it
    view.unmount()
    await act(async () => {})
    expect(wroteFor('epoch-1')).toEqual([
      [SERVER, 'session-1', { epoch: 'epoch-1', itemId: 'a1', position: { sequence: 1, index: 0 } }]
    ])
  })

  it('asks the local runtime again once it reports capabilities after the opening probe failed', async () => {
    client.readStructuredAgentSessionReadPosition.mockRejectedValueOnce(
      new Error('The local runtime has not reported its capabilities.')
    )
    const view = await openOn('epoch-1', LOCAL)
    expect(client.readStructuredAgentSessionReadPosition).toHaveBeenCalledTimes(1)

    await act(async () => localCapabilities.listeners.forEach((listener) => listener()))
    await act(async () => {})
    expect(client.readStructuredAgentSessionReadPosition).toHaveBeenCalledTimes(2)
    view.unmount()
    await act(async () => {})
    expect(wroteFor('epoch-1')).toEqual([
      [LOCAL, 'session-1', { epoch: 'epoch-1', itemId: 'a1', position: { sequence: 1, index: 0 } }]
    ])
  })

  it('draws no line, writes nothing and asks no more once a server answered it predates read positions', async () => {
    client.readStructuredAgentSessionReadPosition.mockResolvedValue(null)
    const view = await openOn('epoch-1', SERVER)
    await regainContact()
    expect(client.readStructuredAgentSessionReadPosition).toHaveBeenCalledTimes(1)
    expect(view.result.current).toBeNull()
    view.unmount()
    await act(async () => {})
    expect(client.markStructuredAgentSessionRead).not.toHaveBeenCalled()
  })

  it("ignores a retried read that answers after the chat's epoch changed", async () => {
    let answerLate: (reply: { position: null }) => void = () => {}
    client.readStructuredAgentSessionReadPosition
      .mockRejectedValueOnce(new Error('timed out'))
      .mockImplementationOnce(() => new Promise((resolve) => (answerLate = resolve)))
    const view = await openOn('epoch-1', SERVER)
    await regainContact()

    view.rerender({ epoch: 'epoch-2' })
    await act(async () => {})
    await act(async () => answerLate({ position: null }))
    view.unmount()
    await act(async () => {})
    expect(wroteFor('epoch-1')).toEqual([])
    expect(wroteFor('epoch-2')).toHaveLength(1)
  })
})
