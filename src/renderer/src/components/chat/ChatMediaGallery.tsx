import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, File, Image as ImageIcon, Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { PanZoomImageDialog } from '@/components/editor/PanZoomImageDialog'
import { ChatImageAnnotation } from './ChatImageAnnotation'
import {
  readChatAttachment,
  saveChatAttachmentCopy,
  type ChatAttachmentPreview
} from './chat-attachment-reader'
import {
  type CapturedChatMedia,
  captureChatMedia,
  ChatMediaGalleryContext,
  useChatMediaTrigger,
  type ChatAnnotationDestination,
  type ChatMediaEntry,
  type ChatMediaGallery
} from './chat-media-gallery-context'
import { translate } from '@/i18n/i18n'
import { ChatAppearanceScope } from './chat-appearance-style'

const PdfViewer = lazy(() => import('@/components/editor/PdfViewer'))
type OpenMedia = { entries: CapturedChatMedia[]; index: number; opener: HTMLElement }

export function ChatMediaGalleryProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const records = useMemo(() => new WeakMap<Element, ChatMediaEntry>(), [])
  const [open, setOpen] = useState<OpenMedia | null>(null)
  const [destination, setDestination] = useState<ChatAnnotationDestination | null>(null)
  const controller = useMemo<ChatMediaGallery>(
    () => ({
      register(trigger, entry) {
        records.set(trigger, entry)
        return () => records.delete(trigger)
      },
      open(trigger, entry) {
        const entries = captureChatMedia(trigger, entry, records)
        setOpen({
          entries,
          index: Math.max(
            0,
            entries.findIndex((item) => item.trigger === trigger)
          ),
          opener: trigger
        })
      },
      registerDestination(next) {
        setDestination(next)
        return () => setDestination((current) => (current === next ? null : current))
      }
    }),
    [records]
  )
  const selected = open?.entries[open.index]
  const trigger = selected?.trigger
  useEffect(() => {
    if (!trigger) {
      return
    }
    const root = trigger.closest('[data-chat-view]')
    if (!root) {
      return
    }
    const observer = new MutationObserver(() => {
      if (!root.contains(trigger) || trigger.closest('[inert],[hidden]')) {
        setOpen(null)
      }
    })
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['inert', 'hidden']
    })
    return () => observer.disconnect()
  }, [trigger])
  const step = (direction: number): void => {
    setOpen((current) => {
      if (!current) {
        return null
      }
      for (
        let index = current.index + direction;
        index >= 0 && index < current.entries.length;
        index += direction
      ) {
        if (current.entries[index]?.trigger.isConnected) {
          return { ...current, index }
        }
      }
      return current
    })
  }
  return (
    <ChatMediaGalleryContext.Provider value={controller}>
      {children}
      {open && selected ? (
        <ChatMediaPreview
          entry={selected.entry}
          destination={destination}
          index={open.index}
          count={open.entries.length}
          step={step}
          opener={open.opener}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </ChatMediaGalleryContext.Provider>
  )
}

export function ChatMediaButton({
  entry,
  children
}: {
  entry: ChatMediaEntry
  children?: ReactNode
}): React.JSX.Element {
  const { gallery, trigger } = useChatMediaTrigger(entry)
  if (!gallery) {
    return <>{children ?? entry.name}</>
  }
  return (
    <Button
      ref={trigger}
      type="button"
      variant="outline"
      size="xs"
      data-chat-media-image={entry.image ? '' : undefined}
      aria-label={translate(
        'auto.components.chat.ChatMediaGallery.83bb2d517c',
        'Preview {{value0}}',
        { value0: entry.name }
      )}
      title={entry.name}
      className="max-w-full justify-start"
      onClick={(event) => gallery.open(event.currentTarget, entry)}
    >
      {children ?? (
        <>
          {entry.image ? <ImageIcon aria-hidden /> : <File aria-hidden />}
          <span className="truncate">{entry.name}</span>
        </>
      )}
    </Button>
  )
}

function ChatMediaPreview({
  entry,
  destination,
  index,
  count,
  step,
  opener,
  onClose
}: {
  entry: ChatMediaEntry
  destination: ChatAnnotationDestination | null
  index: number
  count: number
  step: (direction: number) => void
  opener: HTMLElement
  onClose: () => void
}): React.JSX.Element {
  const [loaded, setLoaded] = useState<{
    entry: ChatMediaEntry
    result: ChatAttachmentPreview
  } | null>(null)
  const [failure, setFailure] = useState<ChatMediaEntry | null>(null)
  const [retry, setRetry] = useState(0)
  const [annotating, setAnnotating] = useState<ChatAnnotationDestination | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const saveOperation = useRef<AbortController | null>(null)
  useEffect(() => () => saveOperation.current?.abort(), [])
  useEffect(() => {
    const controller = new AbortController()
    let release: (() => void) | undefined
    const load = async (): Promise<ChatAttachmentPreview> => {
      if (entry.resolveImage) {
        const src = await entry.resolveImage()
        if (src) {
          return { kind: 'image', src }
        }
      }
      if (entry.file) {
        return readChatAttachment(entry.file, controller.signal)
      }
      throw new Error('Image unavailable')
    }
    void load().then(
      (result) => {
        release = 'dispose' in result ? result.dispose : undefined
        if (controller.signal.aborted) {
          release?.()
          return
        }
        setLoaded({ entry, result })
      },
      () => {
        if (!controller.signal.aborted) {
          setFailure(entry)
        }
      }
    )
    return () => {
      controller.abort()
      release?.()
    }
  }, [entry, retry])
  const result = loaded?.entry === entry ? loaded.result : null
  const src = result?.kind === 'image' ? result.src : null
  const restoreFocus = (event: Event): void => {
    event.preventDefault()
    if (opener.isConnected && !opener.closest('[inert],[hidden]')) {
      opener.focus({ preventScroll: true })
    }
  }
  if (annotating && src) {
    return (
      <ChatImageAnnotation
        entry={entry}
        src={src}
        destination={annotating}
        onClose={onClose}
        restoreFocus={restoreFocus}
      />
    )
  }
  const save = () => {
    if (!entry.file || saveOperation.current) {
      return
    }
    const controller = new AbortController()
    saveOperation.current = controller
    setSaving(true)
    setSaveError(null)
    void saveChatAttachmentCopy(entry.file, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setSaveError(error instanceof Error ? error.message : 'Could not save a copy.')
        }
      })
      .finally(() => {
        saveOperation.current = null
        if (!controller.signal.aborted) {
          setSaving(false)
        }
      })
  }
  const controls =
    entry.file && !(result?.kind === 'download' && result.updateRequired) ? (
      <Button type="button" size="xs" variant="ghost" onClick={save} disabled={saving}>
        {saving
          ? translate('auto.components.chat.ChatMediaGallery.6d91ee3876', 'Saving…')
          : translate('auto.components.chat.ChatMediaGallery.677727a905', 'Save a copy')}
      </Button>
    ) : null
  const fallback = (
    <div className="rounded-md border border-border bg-background p-3 text-sm text-foreground">
      {failure === entry ? (
        <>
          <p role="alert">
            {translate('auto.components.chat.ChatMediaGallery.4455f4c4a2', 'Could not load ')}
            {entry.name}.
          </p>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              setFailure(null)
              setRetry(retry + 1)
            }}
          >
            {translate('auto.components.chat.ChatMediaGallery.2a2fd86a17', 'Retry')}
          </Button>
        </>
      ) : result?.kind === 'download' ? (
        <p>{result.notice}</p>
      ) : (
        <p role="status">
          {translate('auto.components.chat.ChatMediaGallery.934492da1f', 'Loading ')}
          {entry.name}…
        </p>
      )}
    </div>
  )
  if (entry.image) {
    return (
      <PanZoomImageDialog
        open
        onOpenChange={(next) => {
          if (!next) {
            onClose()
          }
        }}
        src={src}
        title={entry.name}
        showTitle
        fallback={fallback}
        decodeFailure={
          <p role="alert" className="rounded-md bg-background p-3 text-sm text-destructive">
            {translate('auto.components.chat.ChatMediaGallery.9205cc3fca', 'Could not display ')}
            {entry.name}.
          </p>
        }
        onCloseAutoFocus={restoreFocus}
        onKeyDown={(event) => {
          if (
            !event.altKey &&
            !event.shiftKey &&
            (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
          ) {
            event.preventDefault()
            step(event.key === 'ArrowLeft' ? -1 : 1)
          }
        }}
        toolbarActions={
          <>
            {count > 1 ? (
              <>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={translate(
                    'auto.components.chat.ChatMediaGallery.dd44733aac',
                    'Previous image'
                  )}
                  disabled={index === 0}
                  onClick={() => step(-1)}
                >
                  <ChevronLeft />
                </Button>
                <span role="status" className="shrink-0 px-1 text-xs tabular-nums">
                  {index + 1} / {count}
                </span>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={translate(
                    'auto.components.chat.ChatMediaGallery.73df7efd0a',
                    'Next image'
                  )}
                  disabled={index >= count - 1}
                  onClick={() => step(1)}
                >
                  <ChevronRight />
                </Button>
              </>
            ) : null}
            {destination && src ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={translate(
                  'auto.components.chat.ChatMediaGallery.da1750bc47',
                  'Annotate image'
                )}
                title={translate(
                  'auto.components.chat.ChatMediaGallery.da1750bc47',
                  'Annotate image'
                )}
                onClick={() => setAnnotating(destination)}
              >
                <Pencil />
              </Button>
            ) : null}
            {controls}
            {saveError ? (
              <span role="alert" className="max-w-48 text-xs text-destructive">
                {saveError}
              </span>
            ) : null}
          </>
        }
      />
    )
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) {
          onClose()
        }
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={restoreFocus}
        className="grid max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl"
      >
        <DialogTitle className="truncate pr-6">{entry.name}</DialogTitle>
        {result?.kind === 'text' ? (
          <ChatAppearanceScope className="min-h-0 overflow-auto scrollbar-sleek">
            <pre className="whitespace-pre-wrap break-words rounded-md bg-chat-code-surface p-3 font-mono text-chat-code">
              {result.text}
            </pre>
            {result.truncated ? (
              <p className="py-1 text-xs text-muted-foreground">
                {translate(
                  'auto.components.chat.ChatMediaGallery.26fe3ae91c',
                  'Preview truncated. Save a copy for the full text.'
                )}
              </p>
            ) : null}
          </ChatAppearanceScope>
        ) : result?.kind === 'pdf' ? (
          <div className="relative h-[60vh]">
            <Suspense
              fallback={
                <p role="status">
                  {translate('auto.components.chat.ChatMediaGallery.8c0525ccd8', 'Loading PDF…')}
                </p>
              }
            >
              <PdfViewer content={result.content} filePath={entry.name} />
            </Suspense>
          </div>
        ) : (
          fallback
        )}
        <div className="flex items-center justify-end gap-2">
          {saveError ? (
            <p role="alert" className="text-xs text-destructive">
              {saveError}
            </p>
          ) : null}
          {controls}
        </div>
      </DialogContent>
    </Dialog>
  )
}
