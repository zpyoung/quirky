import { describe, expect, it, vi } from 'vitest'
import { createEditorStore } from '../../editor-slice-test-harness'

function watchStore() {
  const store = createEditorStore()
  const listener = vi.fn()
  const watch = () => {
    listener.mockClear()
    store.subscribe(listener)
    return store.getState()
  }
  return { store, listener, watch }
}

describe('editor cursor-line store notifications', () => {
  it('does not notify subscribers or copy accumulated lines for same-line cursor movement', () => {
    const { store, listener, watch } = watchStore()
    store.setState({
      editorCursorLine: Object.fromEntries(
        Array.from({ length: 250 }, (_, index) => [`file-${index}`, index + 1])
      )
    })
    const before = watch()

    for (let column = 1; column <= 2_000; column += 1) {
      store.getState().setEditorCursorLine('file-49', 50)
    }

    expect(listener).not.toHaveBeenCalled()
    expect(store.getState()).toBe(before)
    expect(store.getState().editorCursorLine).toBe(before.editorCursorLine)
  })

  it('publishes exactly once for a changed line and preserves other file positions', () => {
    const { store, listener, watch } = watchStore()
    store.getState().setEditorCursorLine('local-file', 10)
    store.getState().setEditorCursorLine('remote-file', 30)
    const before = watch().editorCursorLine

    store.getState().setEditorCursorLine('local-file', 11)
    store.getState().setEditorCursorLine('local-file', 11)

    expect(listener).toHaveBeenCalledOnce()
    expect(before).toEqual({ 'local-file': 10, 'remote-file': 30 })
    expect(store.getState().editorCursorLine).toEqual({ 'local-file': 11, 'remote-file': 30 })
  })

  it('records the initial position independently for each file identity', () => {
    const { store, listener, watch } = watchStore()
    watch()
    const local = 'editor:workspace:local:file.ts'
    const remote = 'editor:workspace:runtime-a:file.ts'

    store.getState().setEditorCursorLine(local, 1)
    store.getState().setEditorCursorLine(remote, 1)
    store.getState().setEditorCursorLine(remote, 1)

    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.getState().editorCursorLine).toEqual({ [local]: 1, [remote]: 1 })
  })
})

describe('editor draft publications', () => {
  it.each(['', 'unsaved edit'])('does not publish an identical existing draft: %j', (content) => {
    const { store, listener, watch } = watchStore()
    store.getState().setEditorDraft('/repo/file.ts', content)
    const before = watch()

    store.getState().setEditorDraft('/repo/file.ts', content)

    expect(store.getState()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
  })

  it('publishes a new empty draft and a changed draft exactly once each', () => {
    const { store, listener, watch } = watchStore()
    watch()

    for (const content of ['', 'changed']) {
      listener.mockClear()
      store.getState().setEditorDraft('/repo/file.ts', content)
      expect(store.getState().editorDrafts).toEqual({ '/repo/file.ts': content })
      expect(listener).toHaveBeenCalledTimes(1)
    }
  })

  it('scopes draft equality to the exact editor identity', () => {
    const { store, listener, watch } = watchStore()
    store.getState().setEditorDraft('local-file', 'same text')
    watch()

    store.getState().setEditorDraft('remote-file', 'same text')

    expect(store.getState().editorDrafts).toEqual({
      'local-file': 'same text',
      'remote-file': 'same text'
    })
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
