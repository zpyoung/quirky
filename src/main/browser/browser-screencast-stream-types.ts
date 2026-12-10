import type {
  BrowserScreencastFormat,
  BrowserScreencastFrameMetadata
} from '../../shared/browser-screencast-protocol'
import type { CapturePaintHold } from './guest-paint-hold'

export type BrowserScreencastOptions = {
  format: BrowserScreencastFormat
  quality: number
  maxWidth: number
  maxHeight: number
  viewportWidth?: number
  viewportHeight?: number
  deviceScaleFactor?: number
  mobile?: boolean
  everyNthFrame: number
  minFrameIntervalMs: number
  onFrame: (bytes: Uint8Array<ArrayBufferLike>) => boolean | void
  isViewerBacklogged?: () => boolean
  onEvent?: (event: BrowserScreencastEvent) => void
  onError?: (message: string) => void
  noFrameMessage?: () => string | undefined
  holdPaint?: CapturePaintHold
}

export type BrowserScreencastViewport = Pick<
  BrowserScreencastOptions,
  'viewportWidth' | 'viewportHeight' | 'deviceScaleFactor' | 'mobile'
>

export type BrowserScreencastFrameBudget = Pick<
  BrowserScreencastOptions,
  'quality' | 'maxWidth' | 'maxHeight' | 'everyNthFrame' | 'minFrameIntervalMs'
>

export type BrowserScreencastLaneViewers = Pick<
  BrowserScreencastOptions,
  'onFrame' | 'isViewerBacklogged'
>

export type BrowserScreencastLane = {
  stop: () => void
  updateFrameBudget: (budget: BrowserScreencastFrameBudget) => Promise<void>
}

export type BrowserScreencastSession = {
  stop: () => void
  done: Promise<void>
  updateViewport: (viewport: BrowserScreencastViewport) => Promise<void>
  isViewportApplied?: (viewport: BrowserScreencastViewport) => boolean
  firstLane: BrowserScreencastLane
  openLane: (
    budget: BrowserScreencastFrameBudget,
    viewers: BrowserScreencastLaneViewers
  ) => Promise<BrowserScreencastLane>
}

export type BrowserScreencastEvent =
  | { type: 'dialog'; dialogType: string; message: string; defaultPromptText?: string }
  | { type: 'dialogClosed' }

export type PendingScreencastFrame = {
  metadata: BrowserScreencastFrameMetadata
  image: Uint8Array
  sessionId?: number
  rawBase64?: string
  rawMetadata?: BrowserScreencastFrameMetadata
}

export type ScreencastImageSize = {
  width: number
  height: number
}
