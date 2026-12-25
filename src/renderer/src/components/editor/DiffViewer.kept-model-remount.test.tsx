// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { cleanup, render } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import DiffViewer from './DiffViewer'
import { stubMonacoBrowserApis } from './monaco-browser-api-stubs.test-fixture'

const HEAD = 'export const hello = 1\n'

beforeEach(stubMonacoBrowserApis)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const model of monaco.editor.getModels()) {
    model.dispose()
  }
})

async function mountChanges(
  modifiedContent: string,
  onContentChange: (content: string) => void,
  onSave?: (content: string) => void
): Promise<{
  unmount: () => void
  model: monaco.editor.ITextModel
  modifiedEditor: monaco.editor.ICodeEditor
  showContent: (modifiedContent: string) => void
}> {
  const changesView = (content: string): React.JSX.Element => (
    <DiffViewer
      modelKey="tab-1"
      modelOwnerKey="tab-1"
      originalModelKey="tab-1:original:head"
      originalContent={HEAD}
      modifiedContent={content}
      language="plaintext"
      filePath="/repo/src/index.ts"
      relativePath="src/index.ts"
      sideBySide
      editable
      onContentChange={onContentChange}
      onSave={onSave}
    />
  )
  const view = render(changesView(modifiedContent))
  // An editable DiffViewer focuses its modified pane last in onMount, after the kept-model sync.
  const modifiedEditor = await vi.waitFor(() => {
    const mounted = monaco.editor.getDiffEditors()[0]?.getModifiedEditor()
    expect(mounted?.hasTextFocus()).toBe(true)
    return mounted!
  })
  return {
    unmount: view.unmount,
    model: modifiedEditor.getModel()!,
    modifiedEditor,
    showContent: (content) => view.rerender(changesView(content))
  }
}

it('shows text changed elsewhere while unmounted, and Undo cannot bring the old text back', async () => {
  const onContentChange = vi.fn()
  const first = await mountChanges(HEAD, onContentChange)
  first.model.pushEditOperations(
    [],
    [{ range: first.model.getFullModelRange(), text: `${HEAD}// typed in Changes\n` }],
    () => null
  )
  first.unmount()
  onContentChange.mockClear()

  const fromEdit = `${HEAD}// typed in Changes\nexport const fromEdit = 1\n`
  const { model } = await mountChanges(fromEdit, onContentChange)

  expect(model.getValue()).toBe(fromEdit)
  expect(onContentChange).not.toHaveBeenCalled()
  await model.undo()
  expect(model.getValue()).toBe(fromEdit)
})

it('keeps undo history across a remount whose text did not change', async () => {
  const onContentChange = vi.fn()
  const first = await mountChanges(HEAD, onContentChange)
  first.model.pushEditOperations(
    [],
    [{ range: first.model.getFullModelRange(), text: `${HEAD}// typed\n` }],
    () => null
  )
  first.unmount()

  const { model } = await mountChanges(`${HEAD}// typed\n`, onContentChange)
  await model.undo()

  expect(model.getValue()).toBe(HEAD)
})

it('keeps undo history across a remount of a file that starts with a BOM', async () => {
  const onContentChange = vi.fn()
  const bomHead = `\uFEFF${HEAD}`
  const first = await mountChanges(bomHead, onContentChange)
  first.model.pushEditOperations(
    [],
    [{ range: first.model.getFullModelRange(), text: `${HEAD}// typed\n` }],
    () => null
  )
  first.unmount()

  const { model } = await mountChanges(`\uFEFF${HEAD}// typed\n`, onContentChange)
  await model.undo()

  expect(model.getValue()).toBe(HEAD)
})

it('emits and saves edits with the BOM of the file, without editing the model again', async () => {
  const onContentChange = vi.fn()
  const onSave = vi.fn()
  const edited = `\uFEFF${HEAD}// typed\n`
  const { model, modifiedEditor, showContent } = await mountChanges(
    `\uFEFF${HEAD}`,
    onContentChange,
    onSave
  )
  model.pushEditOperations(
    [],
    [{ range: model.getFullModelRange(), text: `${HEAD}// typed\n` }],
    () => null
  )
  expect(onContentChange.mock.calls).toEqual([[edited]])

  // The emitted text comes back as the draft prop.
  showContent(edited)
  expect(onContentChange).toHaveBeenCalledTimes(1)

  const modifier = getShortcutPlatform() === 'darwin' ? 'metaKey' : 'ctrlKey'
  modifiedEditor
    .getContainerDomNode()
    .dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', [modifier]: true }))
  expect(onSave.mock.calls).toEqual([[edited]])
})

it('keeps Changes typing that never became a draft when the text did not change elsewhere', async () => {
  // Read-only and CSV-preview tabs refuse drafts, so the props stay at the disk text while the model has the typing.
  const first = await mountChanges(HEAD, vi.fn())
  first.model.pushEditOperations(
    [],
    [{ range: first.model.getFullModelRange(), text: `${HEAD}// typed\n` }],
    () => null
  )
  first.unmount()

  const { model } = await mountChanges(HEAD, vi.fn())

  expect(model.getValue()).toBe(`${HEAD}// typed\n`)
  await model.undo()
  expect(model.getValue()).toBe(HEAD)
})
