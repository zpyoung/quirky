import { useRef } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { resolveRetainedTerminalHandles } from '../session/mobile-terminal-prune-decision'
import { mountHook } from '../test-support/mounted-react'
import { useBufferedTerminalDrafts } from './use-buffered-terminal-drafts'

type BufferedDraftHook = ReturnType<typeof useBufferedTerminalDrafts>
type Send = ReturnType<BufferedDraftHook['beginBufferedTerminalDraftSend']>

function mountDrafts(activeHandle: string | null = 'terminal') {
  const mounted = mountHook((handle: string | null) => {
    const activeHandleRef = useRef(handle)
    activeHandleRef.current = handle
    return useBufferedTerminalDrafts({ activeHandle: handle, activeHandleRef })
  }, activeHandle)
  return {
    hook: () => mounted.current,
    renderCount: () => mounted.renders.length,
    activate: (handle: string | null) => mounted.rerender(handle),
    type: (text: string) => act(() => mounted.current.setInput(text))
  }
}

const surface = (id: string, terminal: string | null) => ({ id, leafId: 'leaf-1', terminal })
const TAB = surface('tab-1', 'terminal')
const OLD = surface('tab-old', 'terminal-old')
const REMINTED = surface('tab-reminted', 'terminal-new')

describe('useBufferedTerminalDrafts', () => {
  it('does not re-render for an unchanged terminal reconciliation', () => {
    const { hook, renderCount } = mountDrafts()
    const initialRenderCount = renderCount()
    act(() => hook().reconcileTerminalTabs([TAB], [TAB]))

    expect(renderCount()).toBe(initialRenderCount)
  })

  it('does not re-render when terminal-list pruning retains every mapped draft', () => {
    const { hook, renderCount, type } = mountDrafts()
    type('draft')
    act(() => hook().reconcileTerminalTabs([TAB], [TAB]))
    const renderCountBeforePrune = renderCount()

    act(() => hook().pruneDrafts(new Set()))

    expect(renderCount()).toBe(renderCountBeforePrune)
  })

  it('carries an unsent draft through a pending-handle remint', () => {
    const { hook, activate, type } = mountDrafts('terminal-old')
    type('keep across reload')
    act(() => {
      hook().reconcileTerminalTabs([OLD], [surface('tab-old', null)])
      activate(null)
    })
    act(() => {
      hook().reconcileTerminalTabs([surface('tab-old', null)], [REMINTED])
      activate('terminal-new')
    })

    expect(hook().input).toBe('keep across reload')
  })

  it('carries an unsent draft through a transient empty snapshot and handle remint', () => {
    const { hook, activate, type } = mountDrafts('terminal-old')
    type('keep through empty snapshot')
    act(() => {
      hook().reconcileTerminalTabs([OLD], [], { retainMissingSurfaces: true })
      activate(null)
    })
    act(() => {
      hook().reconcileTerminalTabs([], [REMINTED])
      activate('terminal-new')
    })

    expect(hook().input).toBe('keep through empty snapshot')
  })

  it.each([
    {
      name: 'restores a rejected send to its reminted terminal surface',
      remint: (hook: BufferedDraftHook) => hook.reconcileTerminalTabs([OLD], [REMINTED])
    },
    {
      name: 'restores a rejected send after a transient empty snapshot remints its surface',
      remint: (hook: BufferedDraftHook) => {
        hook.reconcileTerminalTabs([OLD], [], { retainMissingSurfaces: true })
        hook.reconcileTerminalTabs([], [REMINTED])
      }
    }
  ])('$name', ({ remint }) => {
    const { hook, activate, type } = mountDrafts('terminal-old')
    type('rejected command')
    let send!: Send
    act(() => {
      send = hook().beginBufferedTerminalDraftSend('terminal-old', hook().input)
      remint(hook())
      activate('terminal-new')
    })
    act(() => hook().restoreRejectedDraft(send))

    expect(hook().input).toBe('rejected command')
  })

  it('keeps mapped drafts during terminal-list gaps but prunes them after confirmed close', () => {
    const { hook, type } = mountDrafts()
    type('bounded draft')
    act(() => {
      hook().reconcileTerminalTabs([TAB], [surface('tab-1', null)])
      hook().pruneDrafts(new Set())
    })
    expect(hook().input).toBe('bounded draft')

    act(() => {
      hook().reconcileTerminalTabs([surface('tab-1', null)], [])
      hook().pruneDrafts(new Set())
    })
    expect(hook().input).toBe('')
  })

  it('preserves an intentional clear after the optimistic send clear', () => {
    const { hook, type } = mountDrafts()
    type('rejected command')
    let send!: Send
    act(() => {
      send = hook().beginBufferedTerminalDraftSend('terminal', hook().input)
    })
    type('new command')
    type('')
    expect(hook().settleBufferedTerminalDraftSend(send)).toBe(false)
    act(() => hook().restoreRejectedDraft(send))

    expect(hook().input).toBe('')
  })

  it('restores by origin after a tab switch and preserves stable callback identities', () => {
    const { hook, activate, type } = mountDrafts('terminal-a')
    const callbacks = () => [
      hook().beginBufferedTerminalDraftSend,
      hook().pruneDrafts,
      hook().reconcileTerminalTabs,
      hook().resetDrafts,
      hook().restoreRejectedDraft,
      hook().setInput,
      hook().settleBufferedTerminalDraftSend
    ]
    const initialCallbacks = callbacks()
    type('  echo exact–text  ')
    let send!: Send
    act(() => {
      send = hook().beginBufferedTerminalDraftSend('terminal-a', hook().input)
      activate('terminal-b')
    })
    type('new command for B')
    act(() => hook().restoreRejectedDraft(send))
    activate('terminal-a')

    expect(hook().input).toBe('  echo exact–text  ')
    for (const [index, callback] of callbacks().entries()) {
      expect(callback).toBe(initialCallbacks[index])
    }
  })

  // terminal.list omits a chat-covered handle while the desktop graph reloads, so only the
  // retained set keeps the draft there.
  const listedHandles = new Set(['other-terminal'])
  const retainedHandles = resolveRetainedTerminalHandles({
    liveHandles: listedHandles,
    showNativeChat: true,
    activeHandle: 'covered-terminal'
  })

  it('keeps a chat-covered draft against the retained set and drops it against the raw list', () => {
    const { hook, type } = mountDrafts('covered-terminal')
    type('half-typed command')

    act(() => hook().pruneDrafts(retainedHandles))
    expect(hook().input).toBe('half-typed command')

    act(() => hook().pruneDrafts(listedHandles))
    expect(hook().input).toBe('')
  })

  it('keeps a chat-covered pending restoration against the retained set only', () => {
    const { hook, type } = mountDrafts('covered-terminal')
    type('rejected command')
    const sendAndRestoreAfterPrune = (handles: ReadonlySet<string>) => {
      let send!: Send
      act(() => {
        send = hook().beginBufferedTerminalDraftSend('covered-terminal', hook().input)
      })
      act(() => hook().pruneDrafts(handles))
      act(() => hook().restoreRejectedDraft(send))
    }

    sendAndRestoreAfterPrune(retainedHandles)
    expect(hook().input).toBe('rejected command')

    sendAndRestoreAfterPrune(listedHandles)
    expect(hook().input).toBe('')
  })

  it('drops ended-handle and route-reset restoration metadata', () => {
    const { hook, type } = mountDrafts()
    type('rejected command')
    act(() => {
      const send = hook().beginBufferedTerminalDraftSend('terminal', hook().input)
      hook().reconcileTerminalTabs([TAB], [])
      hook().restoreRejectedDraft(send)
    })
    expect(hook().input).toBe('')

    type('route draft')
    act(() => {
      const send = hook().beginBufferedTerminalDraftSend('terminal', hook().input)
      hook().resetDrafts()
      hook().restoreRejectedDraft(send)
    })
    expect(hook().input).toBe('')
  })
})
