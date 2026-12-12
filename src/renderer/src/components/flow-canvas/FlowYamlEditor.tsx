import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import { installMonacoEditorFindShortcut } from '@/components/editor/editor-shortcuts'
import { syncContentOnMount, syncContentUpdate } from '@/components/editor/monaco-content-sync'
import { monacoFindOptions } from '@/components/editor/monaco-find-options'
import { useDocumentDarkTheme } from '@/hooks/use-document-dark-theme'
import { computeEditorFontSize, resolveEditorFontFamily } from '@/lib/editor-font-zoom'
import { monacoThemeFor } from '@/lib/monaco-graphite-theme'
import '@/lib/monaco-setup'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'

const MARKER_OWNER = 'flow-yaml-editor'

export type FlowYamlMarker = {
  /** One-based line. */
  line: number
  /** One-based column; the whole line is marked when omitted. */
  column?: number
  message: string
}

type FlowYamlEditorProps = {
  value: string
  ariaLabel: string
  onChange: (value: string) => void
  className?: string
  /** Error squiggles shown in the editor; pass a stable array so they are not reapplied every render. */
  markers?: readonly FlowYamlMarker[]
  readOnly?: boolean
  slot?: string
}

/** Monaco YAML editor that stays in sync with an externally owned buffer and shows error markers. */
export function FlowYamlEditor({
  value,
  ariaLabel,
  onChange,
  className,
  markers,
  readOnly = false,
  slot = 'flow-yaml-editor'
}: FlowYamlEditorProps): React.JSX.Element {
  const settings = useAppStore((state) => state.settings)
  const editorFontZoomLevel = useAppStore((state) => state.editorFontZoomLevel)
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const monacoRef = useRef<Monaco | null>(null)
  const markersRef = useRef(markers)
  const contentRef = useRef(value)
  const lastSyncedContentRef = useRef(value)
  const isApplyingProgrammaticContentRef = useRef(false)

  const fontSize = computeEditorFontSize(settings?.terminalFontSize ?? 13, editorFontZoomLevel)
  const fontFamily = resolveEditorFontFamily(settings)
  const isDark = useDocumentDarkTheme()
  const hasMarkers = (markers?.length ?? 0) > 0

  const options = useMemo<editor.IStandaloneEditorConstructionOptions>(
    () => ({
      ariaLabel,
      automaticLayout: true,
      contextmenu: true,
      dropIntoEditor: { enabled: false },
      find: monacoFindOptions,
      folding: true,
      fontFamily,
      fontSize,
      glyphMargin: false,
      insertSpaces: true,
      lineNumbers: 'on',
      minimap: { enabled: false },
      overviewRulerBorder: false,
      overviewRulerLanes: 0,
      padding: { top: 12, bottom: 12 },
      readOnly,
      renderLineHighlight: 'line',
      renderValidationDecorations: hasMarkers ? 'on' : 'editable',
      scrollBeyondLastLine: false,
      scrollbar: {
        horizontalScrollbarSize: 8,
        verticalScrollbarSize: 8
      },
      stickyScroll: { enabled: false },
      tabSize: 2,
      wordWrap: 'off'
    }),
    [ariaLabel, fontFamily, fontSize, hasMarkers, readOnly]
  )

  const applyMarkers = useCallback(() => {
    const monacoApi = monacoRef.current
    const model = editorRef.current?.getModel()
    if (!monacoApi || !model) {
      return
    }
    const lineCount = model.getLineCount()
    monacoApi.editor.setModelMarkers(
      model,
      MARKER_OWNER,
      (markersRef.current ?? []).map((marker) => {
        const line = Math.min(Math.max(1, marker.line), lineCount)
        return {
          severity: monacoApi.MarkerSeverity.Error,
          message: marker.message,
          startLineNumber: line,
          endLineNumber: line,
          startColumn: marker.column ?? 1,
          endColumn: marker.column ? marker.column + 1 : model.getLineMaxColumn(line)
        }
      })
    )
  }, [])

  const handleChange = useCallback(
    (nextValue: string | undefined) => {
      if (isApplyingProgrammaticContentRef.current) {
        return
      }
      const next = nextValue ?? ''
      lastSyncedContentRef.current = next
      onChange(next)
    },
    [onChange]
  )

  const handleMount = useCallback<OnMount>(
    (editorInstance, monacoInstance) => {
      editorRef.current = editorInstance
      monacoRef.current = monacoInstance
      const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
      isApplyingProgrammaticContentRef.current = true
      try {
        if (syncContentOnMount(editorInstance, contentRef.current)) {
          lastSyncedContentRef.current = contentRef.current
        }
      } finally {
        isApplyingProgrammaticContentRef.current = false
      }
      applyMarkers()
      editorInstance.onDidDispose(() => {
        cleanupFindShortcut()
        if (editorRef.current === editorInstance) {
          editorRef.current = null
        }
      })
    },
    [applyMarkers]
  )

  // Why: form edits and file switches rewrite the YAML buffer while Monaco
  // stays mounted; sync via undoable model edits so Cmd+Z keeps working.
  useLayoutEffect(() => {
    contentRef.current = value
    const mountedEditor = editorRef.current
    if (!mountedEditor || lastSyncedContentRef.current === value) {
      return
    }
    isApplyingProgrammaticContentRef.current = true
    try {
      syncContentUpdate(mountedEditor, value)
      lastSyncedContentRef.current = value
    } finally {
      isApplyingProgrammaticContentRef.current = false
    }
  }, [value])

  useEffect(() => {
    markersRef.current = markers
    applyMarkers()
  }, [markers, value, applyMarkers])

  return (
    <div
      data-slot={slot}
      className={cn(
        'relative h-[560px] min-h-[420px] w-full overflow-hidden rounded-lg border border-border/70 bg-editor-surface',
        'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
        className
      )}
    >
      <div className="absolute inset-0">
        <Editor
          height="100%"
          language="yaml"
          defaultValue={value}
          theme={monacoThemeFor(isDark)}
          onChange={handleChange}
          onMount={handleMount}
          options={options}
          loading={<div className="h-full w-full bg-editor-surface" aria-hidden="true" />}
        />
      </div>
    </div>
  )
}
