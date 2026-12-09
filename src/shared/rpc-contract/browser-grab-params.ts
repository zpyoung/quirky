import { z } from 'zod'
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

export const GrabSetMode = GrabTarget.extend({
  enabled: z.boolean()
})

export const GrabAwait = GrabTarget.extend({
  opId: z.string().min(1).max(120)
})

export const GrabCaptureSelection = GrabTarget.extend({
  rect: z.object({ x: finite, y: finite, width: finite, height: finite })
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
