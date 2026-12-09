import type { CSSProperties } from 'react'
import type { BrowserScreencastFrameMetadata } from '../../../../../shared/browser-screencast-protocol'
import { getPositiveFiniteNumber } from './remote-browser-page-input-model'

// Why the device size and not the bitmap's: the host labels every frame with the CSS viewport it
// shows, while the bitmap's own size moves with DPR and the frame budget's scaling.
export function getRemoteBrowserFrameStyle(
  metadata: BrowserScreencastFrameMetadata | null,
  /** A viewport preset's page shows at its own size, as a local preset box does, and only shrinks to fit. */
  capAtViewportSize = false
): CSSProperties {
  const width = getPositiveFiniteNumber(metadata?.deviceWidth)
  const height = getPositiveFiniteNumber(metadata?.deviceHeight)
  if (!width || !height) {
    return { width: '100%', height: '100%', objectFit: 'fill', objectPosition: 'top left' }
  }
  // Why contain: a host can stream a smaller viewport than this pane asked for (it cannot paint
  // past its own view), and a frame from before a resize lands in a pane of another shape.
  // Stretching either distorts the page. Pointer input reads this box back off the image.
  const aspect = width / height
  return {
    inset: 0,
    margin: 'auto',
    width: `min(100cqw, calc(100cqh * ${aspect})${capAtViewportSize ? `, ${width}px` : ''})`,
    height: `min(100cqh, calc(100cqw / ${aspect})${capAtViewportSize ? `, ${height}px` : ''})`,
    objectFit: 'fill'
  }
}

const REMOTE_CURSORS: Readonly<Record<string, string>> = {
  hand: 'pointer',
  text: 'text',
  crosshair: 'crosshair',
  'vertical-text': 'vertical-text',
  move: 'move',
  grab: 'grab',
  grabbing: 'grabbing',
  wait: 'wait',
  progress: 'progress',
  help: 'help',
  copy: 'copy',
  alias: 'alias',
  'context-menu': 'context-menu',
  cell: 'cell',
  'not-allowed': 'not-allowed',
  nodrop: 'no-drop',
  'e-resize': 'e-resize',
  'w-resize': 'w-resize',
  'n-resize': 'n-resize',
  's-resize': 's-resize',
  'ne-resize': 'ne-resize',
  'nw-resize': 'nw-resize',
  'se-resize': 'se-resize',
  'sw-resize': 'sw-resize',
  'ew-resize': 'ew-resize',
  'ns-resize': 'ns-resize',
  'nesw-resize': 'nesw-resize',
  'nwse-resize': 'nwse-resize',
  'col-resize': 'col-resize',
  'row-resize': 'row-resize',
  'zoom-in': 'zoom-in',
  'zoom-out': 'zoom-out',
  none: 'none'
}

export function getRemoteBrowserCursor(cursor: string | undefined): string {
  return cursor && Object.hasOwn(REMOTE_CURSORS, cursor)
    ? (REMOTE_CURSORS[cursor] ?? 'default')
    : 'default'
}
