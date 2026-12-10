import { z } from 'zod'
import { parseGrabLabelAvoidArea, type BrowserGrabLabelAvoidArea } from '../browser-grab-types'
import {
  isValidBrowserAnnotationViewportBridgeMarkers,
  isValidBrowserAnnotationViewportBridgeToken,
  type BrowserAnnotationViewportBridgeMarker
} from '../browser-annotation-viewport-bridge'

export const GrabTarget = z.object({
  worktree: z.string().min(1),
  page: z.string().min(1)
})
export type BrowserGrabTarget = z.infer<typeof GrabTarget>

const finite = z.number().finite()
const requestId = z.string().min(1).max(200)

export const GrabSetMode = GrabTarget.extend({
  enabled: z.boolean(),
  requestId: requestId.optional(),
  paletteKeys: z.boolean().optional()
})

export const GrabAwait = GrabTarget.extend({
  opId: z.string().min(1).max(120),
  requestId: requestId.optional()
})

export const GrabCaptureSelection = GrabTarget.extend({
  rect: z.object({ x: finite, y: finite, width: finite, height: finite }),
  selectionId: requestId.optional()
})

export const GrabCancel = GrabTarget.extend({ requestId: requestId.optional() })
export const GrabCaptureClean = GrabTarget.extend({ requestId })
export const GrabNavigate = GrabTarget.extend({
  direction: z.enum(['up', 'down', 'left', 'right'])
})
export const GrabPickedPresent = GrabTarget.extend({
  selectionId: requestId,
  interactive: z.boolean().optional()
})
export const GrabLabelAvoidArea = GrabTarget.extend({
  area: z.custom<BrowserGrabLabelAvoidArea | null>(
    (area) => parseGrabLabelAvoidArea(area) !== undefined
  )
})

export const GrabViewportBridge = GrabTarget.extend({
  enabled: z.boolean(),
  emitViewport: z.boolean(),
  markers: z.custom<BrowserAnnotationViewportBridgeMarker[]>(
    isValidBrowserAnnotationViewportBridgeMarkers,
    { message: 'Invalid annotation markers' }
  ),
  selectionId: z.string().max(80).optional(),
  token: z.custom<string>(isValidBrowserAnnotationViewportBridgeToken, {
    message: 'Invalid annotation bridge token'
  })
})
