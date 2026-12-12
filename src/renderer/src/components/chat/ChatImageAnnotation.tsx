import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  chatImageNotes,
  drawChatImageMarks,
  imageMarkBox,
  imageMarkPoint,
  type ImageMark,
  type MarkPoint
} from './chat-image-marks'
import type { ChatAnnotationDestination, ChatMediaEntry } from './chat-media-gallery-context'
import { translate } from '@/i18n/i18n'
import { useChatAppearanceScopeProps } from './chat-appearance-style'

export function ChatImageAnnotation({
  entry,
  src,
  destination,
  onClose,
  restoreFocus
}: {
  entry: ChatMediaEntry
  src: string
  destination: ChatAnnotationDestination
  onClose: () => void
  restoreFocus: (event: Event) => void
}): React.JSX.Element {
  const [marks, setMarks] = useState<ImageMark[]>([])
  const [drag, setDrag] = useState<ImageMark | null>(null)
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [offset] = useState(destination.getOffset)
  const [selected, setSelected] = useState<number | null>(null)
  const start = useRef<MarkPoint | null>(null)
  const scope = useChatAppearanceScopeProps(
    'max-h-[90vh] w-[min(94vw,64rem)] max-w-none overflow-y-auto scrollbar-sleek sm:max-w-none'
  )
  const addMark = (point: MarkPoint, end: MarkPoint) => {
    if (marks.length < 24 && ready && !inFlight.current) {
      setMarks([...marks, { start: point, end, note: '' }])
      setSelected(marks.length)
      setError(null)
    }
  }
  const addToDraft = async () => {
    if (inFlight.current || marks.length === 0) {
      return
    }
    inFlight.current = true
    setSaving(true)
    setError(null)
    try {
      const nextOffset = destination.getOffset()
      const pngBase64 = await drawChatImageMarks(src, marks, nextOffset)
      if (destination.getOffset() !== nextOffset) {
        throw new Error('The draft’s image notes changed. Try adding these marks again.')
      }
      const stem = entry.name.replace(/\.[^.]+$/, '').replace(/-notes(?:-\d+)?$/, '')
      await destination.add({
        name: `${stem}-notes.png`,
        pngBase64,
        notes: chatImageNotes(marks, nextOffset),
        replaceId: entry.draftImageId
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add image notes.')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) {
          if (marks.length > 0) {
            setError('Add the marked copy to the draft or discard your marks.')
          } else {
            onClose()
          }
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={restoreFocus}
        {...scope}
      >
        <DialogTitle>
          {translate('auto.components.chat.ChatImageAnnotation.0ba1fcc833', 'Annotate ')}
          {entry.name}
        </DialogTitle>
        <p className="text-sm text-muted-foreground">
          {translate(
            'auto.components.chat.ChatImageAnnotation.bf0df857ba',
            'Click to pin or drag to mark a box. Add the marked copy and numbered notes to the draft.'
          )}
        </p>
        <div className="relative mx-auto w-fit select-none overflow-hidden rounded-md border border-border">
          <img
            src={src}
            alt={entry.name}
            draggable={false}
            className="block max-h-[48vh] max-w-full object-contain"
            onError={() => setError('Could not load the image.')}
            onLoad={(event) => {
              const image = event.currentTarget
              const allowed = image.naturalWidth * image.naturalHeight <= 33_000_000
              setReady(allowed)
              if (!allowed) {
                setError('Images over 33 megapixels can only be viewed.')
              }
            }}
          />
          <button
            type="button"
            aria-label={translate(
              'auto.components.chat.ChatImageAnnotation.c4d4afa7eb',
              'Place image pin'
            )}
            disabled={!ready || saving || marks.length >= 24}
            className="absolute inset-0 touch-none cursor-crosshair focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
            onClick={(event) => {
              if (event.detail === 0) {
                const center = { x: 0.5, y: 0.5 }
                addMark(center, center)
              }
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) {
                return
              }
              start.current = imageMarkPoint(
                event.currentTarget.getBoundingClientRect(),
                event.clientX,
                event.clientY
              )
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              if (!start.current) {
                return
              }
              setDrag({
                start: start.current,
                end: imageMarkPoint(
                  event.currentTarget.getBoundingClientRect(),
                  event.clientX,
                  event.clientY
                ),
                note: ''
              })
            }}
            onPointerCancel={() => {
              start.current = null
              setDrag(null)
            }}
            onPointerUp={(event) => {
              const point = start.current
              start.current = null
              setDrag(null)
              if (!point) {
                return
              }
              const bounds = event.currentTarget.getBoundingClientRect()
              const end = imageMarkPoint(bounds, event.clientX, event.clientY)
              addMark(
                point,
                Math.hypot((end.x - point.x) * bounds.width, (end.y - point.y) * bounds.height) < 5
                  ? point
                  : end
              )
            }}
          />
          {[...marks, ...(drag ? [drag] : [])].map((mark, index) => {
            const box = imageMarkBox(mark)
            return (
              <div
                key={index}
                className="pointer-events-none absolute border-2 border-primary"
                style={{
                  left: `${box.x * 100}%`,
                  top: `${box.y * 100}%`,
                  width: `${box.width * 100}%`,
                  height: `${box.height * 100}%`,
                  borderWidth: box.width || box.height ? undefined : 0
                }}
              >
                <span className="absolute -top-2 -left-2 flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs text-primary-foreground">
                  {offset + index + 1}
                </span>
              </div>
            )
          })}
        </div>
        {marks.length > 0 ? (
          <ol className="max-h-36 space-y-1 overflow-y-auto scrollbar-sleek">
            {marks.map((mark, index) => (
              <li key={index} className="flex items-center gap-2">
                <span className="w-6 shrink-0 text-right text-xs text-muted-foreground">
                  {offset + index + 1}
                </span>
                <Input
                  key={`${index}-${selected === index}`}
                  autoFocus={selected === index}
                  aria-label={translate(
                    'auto.components.chat.ChatImageAnnotation.ce28f8dd28',
                    'Note {{value0}}',
                    { value0: offset + index + 1 }
                  )}
                  placeholder={translate(
                    'auto.components.chat.ChatImageAnnotation.257b102dcd',
                    'Add a note'
                  )}
                  value={mark.note}
                  maxLength={2000}
                  disabled={saving}
                  onChange={(event) => {
                    const note = event.currentTarget.value
                    setMarks(marks.map((item, at) => (at === index ? { ...item, note } : item)))
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={saving}
                  onClick={() => {
                    setSelected(null)
                    setMarks(marks.filter((_, at) => at !== index))
                  }}
                >
                  {translate('auto.components.chat.ChatImageAnnotation.632f004cfd', 'Remove')}
                </Button>
              </li>
            ))}
          </ol>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
            {marks.length
              ? translate('auto.components.chat.ChatImageAnnotation.f68470683d', 'Discard marks')
              : translate('auto.components.chat.ChatImageAnnotation.a3bcfbb883', 'Cancel')}
          </Button>
          <Button
            type="button"
            disabled={saving || marks.length === 0}
            onClick={() => void addToDraft()}
          >
            {saving
              ? translate('auto.components.chat.ChatImageAnnotation.2b6ef3fa8c', 'Adding…')
              : translate('auto.components.chat.ChatImageAnnotation.9075001646', 'Add to draft')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
