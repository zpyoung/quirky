// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'

const mocks = vi.hoisted(() => ({
  setModelMarkers: vi.fn(),
  model: { getLineCount: () => 3, getLineMaxColumn: (line: number) => line * 10 }
}))

vi.mock('@monaco-editor/react', async () => {
  const { useEffect } = await import('react')
  return {
    default: function MockMonacoEditor(props: {
      onMount?: (editor: unknown, monaco: unknown) => void
    }) {
      useEffect(() => {
        props.onMount?.(
          { getModel: () => mocks.model, onDidDispose: vi.fn() },
          {
            editor: { setModelMarkers: mocks.setModelMarkers },
            MarkerSeverity: { Error: 8 }
          }
        )
      }, [props])
      return null
    },
    loader: { config: vi.fn() }
  }
})

vi.mock('@/lib/monaco-setup', () => ({ monaco: {} }))
vi.mock('@/components/editor/editor-shortcuts', () => ({
  installMonacoEditorFindShortcut: () => vi.fn()
}))
vi.mock('@/components/editor/monaco-content-sync', () => ({
  syncContentOnMount: () => false,
  syncContentUpdate: vi.fn()
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ settings: getDefaultSettings('/tmp'), editorFontZoomLevel: 0 })
}))

import { FlowYamlEditor } from './FlowYamlEditor'

describe('FlowYamlEditor markers', () => {
  afterEach(() => {
    cleanup()
    mocks.setModelMarkers.mockClear()
  })

  it('marks a whole line when no column is given and one character when it is', () => {
    const markers = [
      { line: 2, message: 'whole line' },
      { line: 3, column: 4, message: 'one column' }
    ]
    render(<FlowYamlEditor value="a: 1" ariaLabel="yaml" onChange={vi.fn()} markers={markers} />)
    const applied = mocks.setModelMarkers.mock.calls.at(-1)?.[2]
    expect(applied).toEqual([
      expect.objectContaining({
        severity: 8,
        message: 'whole line',
        startLineNumber: 2,
        startColumn: 1,
        endColumn: 20
      }),
      expect.objectContaining({
        message: 'one column',
        startLineNumber: 3,
        startColumn: 4,
        endColumn: 5
      })
    ])
  })

  it('clamps a marker past the last line onto the last line', () => {
    render(
      <FlowYamlEditor
        value="a: 1"
        ariaLabel="yaml"
        onChange={vi.fn()}
        markers={[{ line: 99, message: 'beyond' }]}
      />
    )
    const applied = mocks.setModelMarkers.mock.calls.at(-1)?.[2]
    expect(applied).toEqual([expect.objectContaining({ startLineNumber: 3, endLineNumber: 3 })])
  })
})
