import { blobToBase64 } from '@/lib/image-blob-png'
import { CHAT_MARKED_IMAGE_MAX_BYTES } from '../../../../shared/native-chat-file-attachments'

export type MarkPoint = { x: number; y: number }
export type ImageMark = { start: MarkPoint; end: MarkPoint; note: string }

export function imageMarkBox({ start, end }: ImageMark) {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x),
    height: Math.abs(start.y - end.y)
  }
}

export function imageMarkPoint(
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  x: number,
  y: number
): MarkPoint {
  return {
    x: Math.max(0, Math.min(1, (x - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (y - bounds.top) / bounds.height))
  }
}

export function chatImageNotes(marks: readonly ImageMark[], offset: number): string {
  return marks
    .map(
      ({ note }, index) =>
        `[Image note ${offset + index + 1}] ${note.trim() || 'See marked region.'}`
    )
    .join('\n')
}

export function chatImageNoteOffset(text: string): number {
  let offset = 0
  for (const match of text.matchAll(/^\[Image note (\d{1,5})\] /gm)) {
    offset = Math.max(offset, Number(match[1]))
  }
  return offset
}

export async function drawChatImageMarks(
  src: string,
  marks: readonly ImageMark[],
  offset: number
): Promise<string> {
  const image = new Image()
  image.src = src
  await image.decode()
  if (image.naturalWidth * image.naturalHeight > 33_000_000) {
    throw new Error('Images over 33 megapixels can only be viewed.')
  }
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('The marked image could not be created.')
  }
  let scale = Math.min(1, 2000 / Math.max(image.naturalWidth, image.naturalHeight))
  while (scale > 0.05) {
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const { width, height } = canvas
    const radius = Math.max(10, Math.floor(Math.min(width, height) / 34))
    context.drawImage(image, 0, 0, width, height)
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.font = `bold ${radius}px sans-serif`
    marks.forEach((mark, index) => {
      const box = imageMarkBox(mark)
      if (box.width || box.height) {
        context.strokeStyle = '#111'
        context.lineWidth = 5
        context.strokeRect(box.x * width, box.y * height, box.width * width, box.height * height)
        context.strokeStyle = '#fff'
        context.lineWidth = 2
        context.strokeRect(box.x * width, box.y * height, box.width * width, box.height * height)
      }
      const x = Math.max(radius, Math.min(width - radius, box.x * width))
      const y = Math.max(radius, Math.min(height - radius, box.y * height))
      context.beginPath()
      context.arc(x, y, radius, 0, 2 * Math.PI)
      context.fillStyle = '#111'
      context.fill()
      context.strokeStyle = '#fff'
      context.lineWidth = 2
      context.stroke()
      context.fillStyle = '#fff'
      context.fillText(String(offset + index + 1), x, y)
    })
    const { promise, resolve } = Promise.withResolvers<Blob | null>()
    canvas.toBlob(resolve, 'image/png')
    const png = await promise
    if (png && png.size <= CHAT_MARKED_IMAGE_MAX_BYTES) {
      return blobToBase64(png)
    }
    scale *= 0.75
  }
  throw new Error('The marked image exceeds the attachment size limit.')
}
