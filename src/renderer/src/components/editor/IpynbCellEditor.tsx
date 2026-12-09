import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Components } from 'react-markdown'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/monaco-setup'
import { computeEditorFontSize, resolveEditorFontStack } from '@/lib/editor-font-zoom'
import { useAppStore } from '@/store'
import { installMonacoEditorFindShortcut } from './editor-shortcuts'
import { syncContentUpdate } from './monaco-content-sync'
import {
  IPYNB_CODE_CELL_PREVIEW_MAX_LINES,
  getIpynbCodeCellPreviewLines
} from './ipynb-code-cell-lines'
import { installIpynbSelectionScroll } from './ipynb-selection-scroll'
import type { IpynbCell } from './ipynb-parse'
import { MarkdownPreviewBody } from './MarkdownPreviewBody'
import { IPYNB_MARKDOWN_CELL_COMPONENTS, IpynbCellAttachments } from './IpynbMarkdownImage'
import { useMonacoColorizedLines } from './MonacoCodeExcerpt'
import { useDocumentDarkTheme } from '@/hooks/use-document-dark-theme'
import { monacoThemeFor } from '@/lib/monaco-graphite-theme'

const NO_MARKDOWN_COMPONENTS: Components = {}
// Box metrics the preview and the live editor share, so activating a cell never shifts it.
const CODE_LAYOUT = { lineHeight: 20, paddingY: 4, paddingX: 12 } as const
// Fixed rows keep colorized blank lines one line tall; preflight gives <code> its own font.
const CODE_ROW_STYLE = {
  height: CODE_LAYOUT.lineHeight,
  paddingInline: CODE_LAYOUT.paddingX,
  fontFamily: 'inherit'
} as const

export function IpynbMarkdownCell({
  source,
  components = NO_MARKDOWN_COMPONENTS
}: {
  source: string
  components?: Components
}): React.JSX.Element {
  const isDark = useDocumentDarkTheme()
  return (
    <div className={isDark ? 'markdown-dark' : 'markdown-light'}>
      <div className="markdown-body">
        <MarkdownPreviewBody content={source} components={components} />
      </div>
    </div>
  )
}

type IpynbCellSourceProps = {
  /** Null for cells without a stable id, whose position-based key can move to another cell. */
  modelKey: string | null
  cell: IpynbCell
  source: string
  active: boolean
  onActivate: () => void
  onDeactivate: () => void
  onChange: (source: string) => void
}

type CellPress = { x: number; y: number; previewScrollsX: boolean; replayMousePress: boolean }

/** Rendered cell source (markdown document or colorized code) that swaps to Monaco while active. */
export function IpynbCellSource(props: IpynbCellSourceProps): React.JSX.Element {
  const { cell, source, active, onActivate } = props
  // Where the activating press landed; Monaco opens its caret there, or at the start when null.
  const [press, setPress] = useState<CellPress | null>(null)
  const pressedByTouchRef = useRef(false)
  const activate = (nextPress: CellPress | null): void => {
    setPress(nextPress)
    onActivate()
  }
  const activateOnEnter = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault()
      activate(null)
    }
  }

  if (!active && cell.kind === 'markdown') {
    return (
      <div
        role="button"
        tabIndex={0}
        className="min-h-8 cursor-text rounded-md px-3 py-1 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onDoubleClick={() => activate(null)}
        onKeyDown={activateOnEnter}
      >
        <IpynbCellAttachments attachments={cell.attachments}>
          <IpynbMarkdownCell source={source} components={IPYNB_MARKDOWN_CELL_COMPONENTS} />
        </IpynbCellAttachments>
      </div>
    )
  }

  return (
    <div className="ipynb-code-surface overflow-hidden rounded-md border border-border bg-muted/60 focus-within:border-ring">
      {active ? (
        <IpynbSourceEditor {...props} press={press} />
      ) : (
        <div
          role="button"
          tabIndex={0}
          className="cursor-text outline-none"
          // Why: activating on press (not click) keeps the target stable while the previously active cell collapses.
          onMouseDown={(event) => {
            if (event.button === 0) {
              event.preventDefault()
              const preview = event.currentTarget.firstElementChild
              activate({
                x: event.clientX,
                y: event.clientY,
                // Raw cells wrap in Monaco, so only code cells gain a horizontal scrollbar.
                previewScrollsX:
                  cell.kind === 'code' && !!preview && preview.scrollWidth > preview.clientWidth,
                replayMousePress: shouldReplayMousePress(event, pressedByTouchRef.current)
              })
            }
          }}
          onPointerDown={(event) => {
            pressedByTouchRef.current = event.pointerType === 'touch'
          }}
          onKeyDown={activateOnEnter}
        >
          <IpynbCodePreview source={source} language={cell.language} />
        </div>
      )}
    </div>
  )
}

// Presses on the preview's scrollbar or padding, modified presses and touch only place the caret.
function shouldReplayMousePress(event: React.MouseEvent, pressedByTouch: boolean): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest('code') !== null &&
    event.buttons === 1 &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !pressedByTouch
  )
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function IpynbCodePreview({
  source,
  language
}: {
  source: string
  language: string
}): React.JSX.Element {
  const settings = useAppStore((s) => s.settings)
  const editorFontZoomLevel = useAppStore((s) => s.editorFontZoomLevel)
  const lines = useMemo(() => getIpynbCodeCellPreviewLines(source), [source])
  const htmlLines = useMonacoColorizedLines(lines, language)
  return (
    <div
      className="overflow-x-auto text-foreground"
      style={{
        fontFamily: resolveEditorFontStack(settings),
        fontSize: computeEditorFontSize(settings?.terminalFontSize ?? 13, editorFontZoomLevel),
        lineHeight: `${CODE_LAYOUT.lineHeight}px`,
        paddingBlock: CODE_LAYOUT.paddingY,
        // Monaco renders code without the app's body tracking.
        letterSpacing: 0
      }}
    >
      {lines.map((line, index) => (
        <code
          key={index}
          className="block whitespace-pre"
          style={CODE_ROW_STYLE}
          // Plain text shows until Monaco's async colorizer fills in token HTML.
          dangerouslySetInnerHTML={{ __html: htmlLines[index] || escapeHtml(line) }}
        />
      ))}
    </div>
  )
}

function IpynbSourceEditor({
  modelKey,
  cell,
  source,
  press,
  onDeactivate,
  onChange
}: IpynbCellSourceProps & { press: CellPress | null }): React.JSX.Element {
  const settings = useAppStore((s) => s.settings)
  const editorFontZoomLevel = useAppStore((s) => s.editorFontZoomLevel)
  const isDark = useDocumentDarkTheme()
  const fontFamily = resolveEditorFontStack(settings)
  const fontSize = computeEditorFontSize(settings?.terminalFontSize ?? 13, editorFontZoomLevel)
  const containerRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const callbacksRef = useRef({ onChange, onDeactivate })
  const syncingSourceRef = useRef(false)
  const fitHeightRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    callbacksRef.current = { onChange, onDeactivate }
  }, [onChange, onDeactivate])

  useLayoutEffect(() => {
    monaco.editor.setTheme(monacoThemeFor(isDark))
  }, [isDark])

  // Why: created synchronously before paint (not via @monaco-editor/react's async loader), so the
  // swap from the preview never shows a placeholder, an unlaid-out editor or a guessed caret.
  // Keep the model and undo history while external reloads update the cell below.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }
    const { lineHeight, paddingX, paddingY } = CODE_LAYOUT
    // Monaco restores undo for disposed models with this scheme; no other Monaco feature special-cases it.
    const uri =
      modelKey === null
        ? null
        : monaco.Uri.from({ scheme: 'vscode-userdata', path: `/${modelKey}` })
    const model = monaco.editor.createModel(
      source,
      cell.language,
      uri && !monaco.editor.getModel(uri) ? uri : undefined
    )
    const editorInstance = monaco.editor.create(container, {
      dropIntoEditor: { enabled: false },
      model,
      automaticLayout: true,
      fontFamily,
      fontSize,
      // Why: same box as the preview it replaces. No gutter, so the decorations lane is the inset.
      lineHeight,
      padding: { top: paddingY, bottom: paddingY },
      lineNumbers: 'off',
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: paddingX,
      minimap: { enabled: false },
      overviewRulerLanes: 0,
      renderLineHighlight: 'none',
      // The preview has no indent guides; matching it keeps the swap invisible.
      guides: { indentation: false },
      // Clicking (word highlight) or double-clicking (selection highlight) a word should not light
      // up its other occurrences like a search.
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      scrollBeyondLastLine: false,
      // Why: an auto-sized cell must let wheel events scroll the notebook, not trap them.
      scrollbar: { alwaysConsumeMouseWheel: false },
      wordWrap: cell.kind === 'code' ? 'off' : 'on'
    })
    installIpynbSelectionScroll(editorInstance, container)
    editorRef.current = editorInstance
    const maxHeight = IPYNB_CODE_CELL_PREVIEW_MAX_LINES * lineHeight
    // Monaco can add the horizontal scrollbar after measuring lines late; reserve it so that height change cannot end a drag.
    let minHeight = press?.previewScrollsX
      ? editorInstance.getContentHeight() + editorInstance.getLayoutInfo().horizontalScrollbarHeight
      : 0
    const fitHeight = (): void => {
      const height = Math.max(editorInstance.getContentHeight(), minHeight)
      container.style.height = `${Math.min(height, maxHeight)}px`
      editorInstance.layout()
    }
    fitHeightRef.current = fitHeight
    fitHeight()
    editorInstance.onDidContentSizeChange((event) => {
      if (event.contentHeightChanged) {
        minHeight = 0
      }
      fitHeight()
    })
    // Why: restoring a view state marks the visible lines stable, so Monaco tokenizes them now
    // rather than 50ms later; without it the first frame paints uncoloured text.
    editorInstance.restoreViewState(editorInstance.saveViewState())
    // Monaco hit-tests the press against its own lines, so the caret lands where the user pressed.
    const target = press && editorInstance.getTargetAtClientPoint(press.x, press.y)
    if (target?.position) {
      editorInstance.setPosition(target.position)
      // Focus scrolls the notebook to Monaco's hidden input, which stays on line 1 until the caret is rendered.
      editorInstance.render()
    }
    editorInstance.focus()
    if (press?.replayMousePress) {
      // Monaco counts clicks and starts drags from mousedown, so replay the press once the editor has its final size.
      queueMicrotask(() => {
        if (editorRef.current !== editorInstance) {
          return
        }
        const pressTarget = document.elementFromPoint(press.x, press.y)
        if (pressTarget && container.contains(pressTarget)) {
          pressTarget.dispatchEvent(
            new MouseEvent('mousedown', {
              bubbles: true,
              cancelable: true,
              view: window,
              detail: 1,
              buttons: 1,
              clientX: press.x,
              clientY: press.y
            })
          )
        }
      })
    }
    model.onDidChangeContent(() => {
      if (!syncingSourceRef.current) {
        callbacksRef.current.onChange(model.getValue())
      }
    })
    const focusIsInEditor = (): boolean => container.contains(document.activeElement)
    const deactivateUnlessFocusReturned = (): void => {
      if (!focusIsInEditor()) {
        callbacksRef.current.onDeactivate()
      }
    }
    // Why: leaving the app keeps the cell editing so the caret comes back; recheck when the window
    // refocuses because focus may have moved meanwhile, e.g. into a browser pane.
    editorInstance.onDidBlurEditorWidget(() => {
      if (focusIsInEditor()) {
        window.addEventListener('focus', deactivateUnlessFocusReturned, { once: true })
      } else {
        callbacksRef.current.onDeactivate()
      }
    })
    // Escape closes an open widget first; only a bare Escape leaves the cell.
    editorInstance.addCommand(
      monaco.KeyCode.Escape,
      () => callbacksRef.current.onDeactivate(),
      '!suggestWidgetVisible && !findWidgetVisible && !parameterHintsVisible'
    )
    const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
    return () => {
      window.removeEventListener('focus', deactivateUnlessFocusReturned)
      cleanupFindShortcut()
      editorInstance.dispose()
      model.dispose()
      editorRef.current = null
      fitHeightRef.current = null
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-once; see the Why above.
  }, [])

  useLayoutEffect(() => {
    const editorInstance = editorRef.current
    const model = editorInstance?.getModel()
    if (!editorInstance || !model) {
      return
    }
    if (model.getLanguageId() !== cell.language) {
      monaco.editor.setModelLanguage(model, cell.language)
    }
    editorInstance.updateOptions({
      fontFamily,
      fontSize,
      wordWrap: cell.kind === 'code' ? 'off' : 'on'
    })
    syncingSourceRef.current = true
    try {
      syncContentUpdate(editorInstance, source)
    } finally {
      syncingSourceRef.current = false
    }
    fitHeightRef.current?.()
  }, [source, cell.language, cell.kind, fontFamily, fontSize])

  return <div ref={containerRef} />
}
