/* oxlint-disable react-doctor/no-adjust-state-on-prop-change -- Why: PDF loading drives pdf.js document/viewer instances and decode errors through an external worker lifecycle. */
import { type JSX, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Image as ImageIcon, RotateCcw, Save, Search, ZoomIn, ZoomOut } from 'lucide-react'
import * as pdfjsLib from 'pdfjs-dist'
import type {
  EventBus,
  PDFFindController,
  PDFViewer as PdfJsViewer
} from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import PdfFind from './PdfFind'
import { useShortcutLabel } from '@/hooks/useShortcutLabel'
import { useAppStore } from '@/store'
import { usePdfViewerFindShortcut } from './use-pdf-viewer-find-shortcut'

import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { translate } from '@/i18n/i18n'
import { createPdfDocumentLoader, type PdfDocumentLoader } from './pdf-document-loader'
import { createPdfViewerSession } from './pdf-viewer-session'
import { useViewerPendingFocus, type ViewerFocusPane } from './use-viewer-pending-focus'
import {
  applyPdfScalePreference,
  stepPdfScalePreference,
  type PdfScalePreference
} from './pdf-scale-preference'
import { readPdfScalePreference, writePdfScalePreference } from './pdf-scale-preference-storage'
import { EditorCommandOwnerContext } from './editor-command-owner-context'
import { listenForViewerZoomRequests } from './viewer-zoom-request'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { requestEditorFileSave } from './editor-autosave'
import { installEditorSaveShortcut } from './editor-shortcuts'
import {
  attachPdfFormEditing,
  currentPdfFormDraft,
  preparePdfForm,
  retainedPdfFormSource
} from './pdf-form-editing'
import type { PdfFormBaseline } from './pdf-form-state'
import { STAGED_FILE_SAVE_LIMITS } from '../../../../shared/staged-file-save'
import { editorBufferOf } from '@/store/slices/editor/buffers/editor-buffer-record'
import { reopenAsRecoveredPdf } from './stranded-editor-draft-recovery'

const MIN_SCALE = 0.25
const MAX_SCALE = 5
const SCALE_STEP = 1.25
const SCALE_BOUNDS = { min: MIN_SCALE, max: MAX_SCALE, step: SCALE_STEP }

type PdfViewerProps = {
  /** Base64 bytes, for git blobs, diffs and the web client. */
  content: string
  /** An quirky-media URL pdf.js reads by range; wins over `content`. */
  src?: string
  /** The file's size, which pdf.js needs to read `src` by range. */
  byteSize?: number
  filePath: string
  // Why: callers that do not have an owner identity (for example diff and
  // conflict panes) must not persist a preference under a path-only key.
  preferenceKey?: string | null
  // Why: absent means "no scroll memory" — the diff and conflict-review callers
  // mount several viewers on one path, so a shared key would cross-write.
  scrollCacheKey?: string | null
  /** The editor pane this viewer fills; it takes the focus an open hands to that pane. */
  focusPane?: ViewerFocusPane | null
}

export default function PdfViewer(props: PdfViewerProps): JSX.Element {
  const identity = JSON.stringify([
    props.filePath,
    props.preferenceKey ?? null,
    props.scrollCacheKey ?? null
  ])
  return <PdfDocumentViewer key={identity} {...props} />
}

function PdfDocumentViewer({
  content,
  src,
  byteSize,
  filePath,
  preferenceKey = null,
  scrollCacheKey = null,
  focusPane = null
}: PdfViewerProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerDivRef = useRef<HTMLDivElement>(null)
  useViewerPendingFocus(focusPane, containerRef)
  const loaderRef = useRef<PdfDocumentLoader | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [scale, setScale] = useState(1)
  const keybindings = useAppStore((state) => state.keybindings)
  const findShortcutLabel = useShortcutLabel('editor.find')
  const isCommandOwner = useContext(EditorCommandOwnerContext)
  const eventBusRef = useRef<InstanceType<typeof EventBus> | null>(null)
  const findControllerRef = useRef<InstanceType<typeof PDFFindController> | null>(null)
  const pdfViewerRef = useRef<InstanceType<typeof PdfJsViewer> | null>(null)
  const editFileId = focusPane?.file.id ?? null
  const [formWriter] = useState(() => Symbol('pdf-form-view'))
  const [formEditable, setFormEditable] = useState(false)
  const savingRef = useRef(false)
  const [savingForm, setSavingForm] = useState(false)
  const formStatus = useAppStore((state) => {
    const file = editFileId ? state.openFiles.find((open) => open.id === editFileId) : undefined
    if (!file) {
      return 'clean'
    }
    const buffer = editorBufferOf(state, file)
    return buffer.pdfForm?.fields ? (buffer.externalMutation ? 'conflict' : 'dirty') : 'clean'
  })
  const formDirty = formStatus !== 'clean'
  // Why: content reloads rebuild the pdf.js viewer; keep zoom across updates of
  // the same file and restore the durable preference after a remount or restart.
  const scalePreferenceRef = useRef<PdfScalePreference>('page-width')

  const filename = useMemo(() => filePath.split(/[/\\]/).pop() || filePath, [filePath])
  const cleanedContent = useMemo(() => content.replace(/\s/g, ''), [content])

  // Why: every zoom entry point (toolbar, app zoom command, wheel/pinch) must record the
  // scale preference so the next content reload restores it (see scalePreferenceRef).
  const recordScalePreference = useCallback(
    (preference: PdfScalePreference) => {
      scalePreferenceRef.current = preference
      if (preferenceKey) {
        writePdfScalePreference(preferenceKey, preference)
      }
    },
    [preferenceKey]
  )

  const saveForm = useCallback(
    async (copy = false) => {
      const pdfForm = editFileId ? currentPdfFormDraft(editFileId) : undefined
      if (!editFileId || !pdfForm?.fields || savingRef.current) {
        return
      }
      savingRef.current = true
      setSavingForm(true)
      try {
        await (copy
          ? reopenAsRecoveredPdf({ filePath, pdfForm })
          : requestEditorFileSave({ fileId: editFileId }))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        savingRef.current = false
        setSavingForm(false)
      }
    },
    [editFileId, filePath]
  )

  useEffect(() => {
    const root = rootRef.current
    if (!root || !formEditable) {
      return
    }
    return installEditorSaveShortcut(root, () => void saveForm())
  }, [formEditable, saveForm])

  const loadPdf = useCallback(() => {
    const source = src ? { url: src, length: byteSize } : { base64: cleanedContent }
    loaderRef.current?.load(retainedPdfFormSource(editFileId, source))
  }, [byteSize, cleanedContent, editFileId, src])

  useEffect(() => {
    const container = containerRef.current
    const viewerDiv = viewerDivRef.current
    if (!container || !viewerDiv) {
      return
    }

    setPdfError(null)
    scalePreferenceRef.current = preferenceKey
      ? (readPdfScalePreference(preferenceKey) ?? 'page-width')
      : 'page-width'
    const preparedForms = new WeakMap<pdfjsLib.PDFDocumentProxy, PdfFormBaseline>()
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl
    const loader = createPdfDocumentLoader({
      onError: setPdfError,
      ...(editFileId
        ? {
            prepare: async (doc, source) => {
              const size =
                'url' in source
                  ? source.length
                  : 'bytes' in source
                    ? source.bytes.length
                    : source.base64.length * 0.75
              const baseline =
                size && size <= STAGED_FILE_SAVE_LIMITS.maxBytesPerSave
                  ? await preparePdfForm(doc, editFileId)
                  : null
              if (baseline) {
                preparedForms.set(doc, baseline)
              }
            }
          }
        : {}),
      display: (doc) => {
        const preparedForm = preparedForms.get(doc)
        const release =
          preparedForm && editFileId
            ? attachPdfFormEditing(doc, viewerDiv, editFileId, preparedForm, formWriter)
            : null
        let session: ReturnType<typeof createPdfViewerSession>
        try {
          session = createPdfViewerSession({
            container,
            viewerDiv,
            doc,
            scrollCacheKey,
            editForms: release !== null,
            getScalePreference: () => scalePreferenceRef.current,
            scaleBounds: SCALE_BOUNDS,
            onScaleChanging: setScale,
            onWheelZoom: recordScalePreference
          })
        } catch (error) {
          release?.()
          throw error
        }
        setFormEditable(release !== null)
        eventBusRef.current = session.eventBus
        findControllerRef.current = session.findController
        pdfViewerRef.current = session.viewer
        return () => {
          try {
            release?.()
            session.dispose()
          } finally {
            eventBusRef.current = null
            findControllerRef.current = null
            pdfViewerRef.current = null
            setFormEditable(false)
            setFindOpen(false)
          }
        }
      }
    })
    loaderRef.current = loader
    return () => {
      loaderRef.current = null
      loader.dispose()
    }
  }, [editFileId, filePath, formWriter, preferenceKey, recordScalePreference, scrollCacheKey])

  useEffect(() => {
    if (pdfViewerRef.current && editFileId && currentPdfFormDraft(editFileId)?.fields) {
      return
    }
    loadPdf()
    // The view identity may replace the loader while the bytes stay the same.
  }, [editFileId, filePath, loadPdf, preferenceKey, scrollCacheKey])

  const closeFindBar = useCallback(() => {
    const eventBus = eventBusRef.current
    if (eventBus) {
      eventBus.dispatch('findbarclose', { source: null })
    }
    setFindOpen(false)
  }, [])

  const stepZoom = useCallback(
    (direction: 'in' | 'out') => {
      const viewer = pdfViewerRef.current
      if (!viewer) {
        return
      }
      const next = stepPdfScalePreference(viewer.currentScale, direction, SCALE_BOUNDS)
      viewer.currentScale = next.scale
      recordScalePreference(next.preference)
    },
    [recordScalePreference]
  )

  const zoomIn = useCallback(() => stepZoom('in'), [stepZoom])
  const zoomOut = useCallback(() => stepZoom('out'), [stepZoom])

  const zoomReset = useCallback(() => {
    const viewer = pdfViewerRef.current
    if (!viewer) {
      return
    }
    applyPdfScalePreference(viewer, 'page-width', SCALE_BOUNDS)
    recordScalePreference('page-width')
  }, [recordScalePreference])

  useEffect(() => {
    if (!isCommandOwner) {
      return
    }
    return listenForViewerZoomRequests(
      (direction) => (direction === 'reset' ? zoomReset() : stepZoom(direction)),
      rootRef
    )
  }, [isCommandOwner, stepZoom, zoomReset])

  const openFind = useCallback(() => setFindOpen(true), [])
  usePdfViewerFindShortcut({ rootRef, ownsCommands: isCommandOwner, keybindings, openFind })

  const zoomPercent = Math.round(scale * 100)

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      {formStatus === 'conflict' && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b px-4 py-2 text-xs"
        >
          <span>
            {translate(
              'components.editor.pdf.saveConflict',
              'The PDF changed on disk. Your form edits are still open and can be saved to a copy.'
            )}
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={savingForm}
            onClick={() => void saveForm(true)}
          >
            {translate('components.editor.pdf.saveCopy', 'Save a Copy')}
          </Button>
        </div>
      )}
      <div className="relative flex flex-1 flex-col overflow-hidden">
        <PdfFind isOpen={findOpen} onClose={closeFindBar} eventBusRef={eventBusRef} />
        {/* Why: PDFViewer requires its container to be position:absolute.
            The outer div uses all:revert to prevent Tailwind Preflight from
            cascading into pdf.js DOM (text layer misalignment). The inner div
            carries positioning and background since all:revert nullifies classes. */}
        <div style={{ all: 'revert' }}>
          <div
            ref={containerRef}
            // Why: explicit so an open can focus it for PageUp/PageDown; 0 keeps Chromium's scroller Tab stop.
            tabIndex={0}
            style={{
              position: 'absolute',
              inset: '0',
              overflow: 'auto',
              background: 'var(--pdf-viewer-bg, #e4e4e7)'
            }}
            className="scrollbar-editor outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid dark:[--pdf-viewer-bg:#18181b]"
          >
            <div ref={viewerDivRef} className="pdfViewer" />
          </div>
        </div>
        {pdfError ? (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-8 text-sm text-muted-foreground"
          >
            <ImageIcon size={40} />
            <div>{pdfError}</div>
            <div className="max-w-md break-all text-center text-xs">{filename}</div>
            {formDirty && (
              <Button type="button" variant="outline" size="sm" onClick={loadPdf}>
                {translate('components.editor.pdf.retryWithFormDraft', 'Retry with unsaved edits')}
              </Button>
            )}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-4 border-t px-4 py-2 text-xs text-muted-foreground">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="rounded p-1 hover:bg-accent hover:text-foreground disabled:opacity-50"
            onClick={zoomOut}
            disabled={scale <= MIN_SCALE}
            title={translate('auto.components.editor.PdfViewer.fa5d096b00', 'Zoom out')}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="rounded p-1 hover:bg-accent hover:text-foreground"
            onClick={zoomReset}
            title={translate('auto.components.editor.PdfViewer.c0119616d6', 'Fit to width')}
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            className="rounded p-1 hover:bg-accent hover:text-foreground disabled:opacity-50"
            onClick={zoomIn}
            disabled={scale >= MAX_SCALE}
            title={translate('auto.components.editor.PdfViewer.2b6eb1ccd6', 'Zoom in')}
          >
            <ZoomIn size={14} />
          </button>
          <span className="ml-1 tabular-nums">{zoomPercent}%</span>
        </div>
        <button
          type="button"
          className="rounded p-1 hover:bg-accent hover:text-foreground"
          onClick={() => setFindOpen(true)}
          title={translate(
            'auto.components.editor.PdfViewer.069ff59932',
            'Find in PDF ({{value0}})',
            { value0: findShortcutLabel }
          )}
        >
          <Search size={14} />
        </button>
        {(formEditable || formDirty) && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!formDirty || savingForm}
            onClick={() => void saveForm()}
          >
            <Save className="size-3.5" />
            {translate('components.editor.pdf.saveForm', 'Save PDF')}
          </Button>
        )}
        <span className="min-w-0 truncate" title={filename}>
          {filename}
        </span>
        <span>{translate('auto.components.editor.PdfViewer.3e98d500d2', 'PDF preview')}</span>
      </div>
    </div>
  )
}
