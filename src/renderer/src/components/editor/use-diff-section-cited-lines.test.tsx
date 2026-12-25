// @vitest-environment happy-dom
import { useLayoutEffect, useRef, useState } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import type { DiffSection } from './diff-section-types'
import { stubMonacoBrowserApis } from './monaco-browser-api-stubs.test-fixture'
import { useDiffSectionCitedLines } from './use-diff-section-cited-lines'

const LINE_HEIGHT = 20
const VIEWPORT_MIDDLE = 250
const original = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join('\n')
const modified = original.replace('line 10\n', 'changed\n')
const text = {
  kind: 'text',
  originalContent: original,
  modifiedContent: modified,
  originalIsBinary: false,
  modifiedIsBinary: false
} as const
const section: DiffSection = {
  key: 'combined-branch:file.ts',
  path: 'file.ts',
  status: 'modified',
  originalContent: original,
  modifiedContent: modified,
  collapsed: false,
  loading: false,
  dirty: false,
  diffResult: text,
  largeDiffRenderLimit: null
}

let diff: monaco.editor.IStandaloneDiffEditor
let viewport: HTMLElement

beforeEach(() => {
  stubMonacoBrowserApis()
  // Without the stubbed worker Monaco compares on this thread, and the diff here has to finish.
  vi.unstubAllGlobals()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function layoutBox(node: HTMLElement, rectangle: () => DOMRect): void {
  node.getBoundingClientRect = rectangle
  node.getClientRects = () => Object.assign([rectangle()], { item: () => rectangle() })
}

function CitedSection({
  cited,
  shownSection = section,
  narrow = false
}: {
  cited: CitedPassages
  shownSection?: DiffSection
  /** Too narrow for two panes, so Monaco shows one whatever the reader chose. */
  narrow?: boolean
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const outer = useRef<HTMLDivElement>(null)
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const [modifiedEditor, setModifiedEditor] = useState<monaco.editor.ICodeEditor | null>(null)
  useLayoutEffect(() => {
    if (!host.current || !outer.current) {
      throw new Error('Missing editor host')
    }
    viewport = outer.current
    Object.defineProperty(viewport, 'clientHeight', { value: 300, configurable: true })
    layoutBox(viewport, () => new DOMRect(0, 100, 1000, 300))
    const editor = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: false,
      dimension: { width: 1000, height: 2200 },
      lineHeight: LINE_HEIGHT,
      renderSideBySideInlineBreakpoint: narrow ? 2000 : 0,
      hideUnchangedRegions: { enabled: true }
    })
    const models = {
      original: monaco.editor.createModel(original),
      modified: monaco.editor.createModel(modified)
    }
    editor.setModel(models)
    // One pane on screen leaves the old text's own editor without a box.
    const panes = narrow
      ? [editor.getModifiedEditor()]
      : [editor.getOriginalEditor(), editor.getModifiedEditor()]
    for (const pane of panes) {
      const scrolled = viewport
      layoutBox(
        pane.getContainerDomNode(),
        () => new DOMRect(0, 130 - scrolled.scrollTop, 500, 2200)
      )
    }
    diff = editor
    diffEditorRef.current = editor
    editor.getModifiedEditor().setSelection(new monaco.Range(10, 1, 10, 4))
    setModifiedEditor(editor.getModifiedEditor())
    return () => {
      editor.dispose()
      models.original.dispose()
      models.modified.dispose()
    }
  }, [narrow])
  useDiffSectionCitedLines({
    cited,
    section: shownSection,
    diffEditorRef,
    modifiedEditor
  })
  return (
    <div ref={outer} data-combined-diff-viewport="">
      <div ref={host} />
    </div>
  )
}

const citing = (side: 'before' | 'after', line: number) => ({
  path: 'file.ts',
  passages: [{ side, path: 'file.ts', line, endLine: line + 1 }],
  onMissing: vi.fn()
})

function markedLines(pane: monaco.editor.ICodeEditor): number[][] {
  return (pane.getModel()?.getAllDecorations() ?? [])
    .filter(({ options }) => options.className === 'behavior-cited-line')
    .map(({ range }) => [range.startLineNumber, range.endLineNumber])
}

it.each(['before', 'after'] as const)(
  'unfolds, marks and centers %s lines without moving focus or selection',
  async (side) => {
    const field = document.body.appendChild(document.createElement('textarea'))
    field.focus()
    const cited = citing(side, 60)
    render(<CitedSection cited={cited} />)
    const pane = side === 'before' ? diff.getOriginalEditor() : diff.getModifiedEditor()

    await waitFor(() => expect(markedLines(pane)).toEqual([[60, 61]]))
    await waitFor(() => {
      const top = 130 - viewport.scrollTop + pane.getTopForLineNumber(60)
      expect(Math.abs(top - VIEWPORT_MIDDLE)).toBeLessThanOrEqual(1)
    })

    expect(pane.getTopForLineNumber(61) - pane.getTopForLineNumber(60)).toBe(LINE_HEIGHT)
    expect(diff.getModifiedEditor().getSelection()?.toString()).toBe('[10,1 -> 10,4]')
    expect(document.activeElement).toBe(field)
    expect(cited.onMissing).not.toHaveBeenCalled()
    field.remove()
  }
)

it('goes to old lines in a diff too narrow for two panes, and says it can’t mark them', async () => {
  const cited = citing('before', 60)
  render(<CitedSection narrow cited={cited} />)

  await waitFor(() => {
    const top = 130 - viewport.scrollTop + diff.getModifiedEditor().getTopForLineNumber(60)
    expect(Math.abs(top - VIEWPORT_MIDDLE)).toBeLessThanOrEqual(1)
  })
  expect(cited.onMissing).toHaveBeenCalledTimes(1)
})

it('leaves the reader where they scrolled when the row comes back on screen', async () => {
  const cited = citing('after', 60)
  const first = render(<CitedSection cited={cited} />)
  await waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0))
  first.unmount()

  render(<CitedSection cited={cited} />)

  await waitFor(() => expect(markedLines(diff.getModifiedEditor())).toEqual([[60, 61]]))
  await new Promise((resolve) => {
    setTimeout(resolve, 50)
  })
  expect(viewport.scrollTop).toBe(0)
})

it('says so when the diff has no such line or shows no text', async () => {
  const gone = citing('after', 400)
  render(<CitedSection cited={gone} />)
  await waitFor(() => expect(gone.onMissing).toHaveBeenCalled())
  cleanup()

  const binary = citing('after', 10)
  render(
    <CitedSection
      cited={binary}
      shownSection={{
        ...section,
        diffResult: {
          kind: 'binary',
          originalContent: '',
          modifiedContent: '',
          originalIsBinary: true,
          modifiedIsBinary: true
        }
      }}
    />
  )
  await waitFor(() => expect(binary.onMissing).toHaveBeenCalled())
})
