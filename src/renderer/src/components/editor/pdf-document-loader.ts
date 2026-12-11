import * as pdfjsLib from 'pdfjs-dist'
import { buildPdfJsDocumentOptions } from './pdf-js-document-options'
import { createQuirkyMediaRangeTransport } from './pdf-quirky-media-range-transport'

type PdfLoadingTask = ReturnType<typeof pdfjsLib.getDocument>

/** Bytes as base64, or an quirky-media URL (with its size) pdf.js reads by range. */
export type PdfDocumentSource =
  | { base64: string }
  | { bytes: Uint8Array }
  | { url: string; length?: number }

export type PdfDocumentLoader = {
  load: (source: PdfDocumentSource) => void
  dispose: () => void
}

export function createPdfDocumentLoader({
  display,
  onError,
  prepare
}: {
  display: (doc: pdfjsLib.PDFDocumentProxy) => () => void
  onError: (message: string | null) => void
  prepare?: (doc: pdfjsLib.PDFDocumentProxy, source: PdfDocumentSource) => Promise<void>
}): PdfDocumentLoader {
  const tasks = new Set<PdfLoadingTask>()
  let pending: PdfLoadingTask | null = null
  let displayed: { task: PdfLoadingTask; detach: () => void } | null = null
  let disposed = false

  const destroy = (task: PdfLoadingTask): void => {
    if (tasks.delete(task)) {
      void task.destroy().catch(() => {})
    }
  }
  const fail = (error: unknown): void => {
    onError(
      error instanceof Error && error.name === 'PasswordException'
        ? 'This PDF is password-protected'
        : 'Failed to load PDF preview'
    )
  }

  return {
    load: (source) => {
      if (disposed) {
        return
      }
      if (pending) {
        destroy(pending)
        pending = null
      }
      const previous = displayed
      displayed = null
      try {
        // Why: flush the reader's position before the replacement restores it.
        previous?.detach()
      } finally {
        if (previous) {
          destroy(previous.task)
        }
      }
      onError(null)
      // Bound to the task once it exists: a failed range tears down that load, not just its message.
      let failRange: (error: unknown) => void = fail
      const documentSource =
        'url' in source
          ? source.length
            ? {
                range: createQuirkyMediaRangeTransport(source.url, source.length, (error) =>
                  failRange(error)
                )
              }
            : // quirky-media refuses fetch, so a URL is only readable through its sized range transport.
              'Failed to load PDF preview'
          : 'bytes' in source
            ? { data: source.bytes.slice() }
            : decodePdfBase64(source.base64)
      if (typeof documentSource === 'string') {
        onError(documentSource)
        return
      }
      let task: PdfLoadingTask
      try {
        task = pdfjsLib.getDocument(buildPdfJsDocumentOptions(documentSource, document.baseURI))
      } catch (error) {
        fail(error)
        return
      }
      tasks.add(task)
      pending = task
      failRange = (error) => {
        if (disposed || !tasks.has(task)) {
          return
        }
        if (pending === task) {
          pending = null
        }
        const shown = displayed?.task === task ? displayed : null
        try {
          shown?.detach()
        } finally {
          if (shown) {
            displayed = null
          }
          destroy(task)
          fail(error)
        }
      }
      void task.promise.then(
        async (doc) => {
          if (disposed || pending !== task) {
            return
          }
          if (prepare) {
            try {
              await prepare(doc, source)
            } catch (error) {
              if (!disposed && pending === task) {
                pending = null
                destroy(task)
                fail(error)
              }
              return
            }
            if (disposed || pending !== task) {
              return
            }
          }
          pending = null
          try {
            displayed = { task, detach: display(doc) }
            onError(null)
          } catch (error) {
            destroy(task)
            fail(error)
          }
        },
        (error: unknown) => {
          if (disposed || pending !== task) {
            return
          }
          pending = null
          destroy(task)
          fail(error)
        }
      )
    },
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      pending = null
      try {
        displayed?.detach()
      } finally {
        displayed = null
        for (const task of tasks) {
          destroy(task)
        }
      }
    }
  }
}

function decodePdfBase64(content: string): { data: Uint8Array } | string {
  if (!content) {
    return 'Failed to load PDF preview'
  }
  let binary: string
  try {
    binary = window.atob(content)
  } catch {
    return 'Failed to decode PDF content'
  }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return { data: bytes }
}
