import type { BrowserScreencastResult } from '../../../shared/runtime-types'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastSession,
  BrowserScreencastViewport
} from '../../browser/browser-screencast-stream-types'
import type { ScreencastSubscriberDeliveryState } from '../browser-screencast-ghost-subscriber-eviction'
import type { RpcBinarySender } from '../rpc/rpc-binary-sender'
import type { BrowserScreencastFrameCredit } from './browser-screencast-frame-credit'
import type { BrowserCommandTargetParams } from './browser-command-contracts'

export type BrowserScreencastParams = {
  format: 'jpeg' | 'png'
  quality?: number
  maxWidth?: number
  maxHeight?: number
  viewportWidth?: number
  viewportHeight?: number
  deviceScaleFactor?: number
  mobile?: boolean
  everyNthFrame?: number
  minFrameIntervalMs?: number
  frameAck?: 1
  binaryControl?: 1
  downloads?: 1
  downloadCopyStreams?: 1
  prints?: 1
  driverEvents?: 1
  pointerEvents?: 1
  pagePrompts?: 1
  scopedDialogs?: 1
  contextMenus?: 1
  agentCursor?: 1
  fileTransfers?: 1
} & BrowserCommandTargetParams

export type BrowserScreencastStartResult = {
  subscriptionId: string
  ready: Extract<BrowserScreencastResult, { type: 'ready' }>
  session: Pick<BrowserScreencastSession, 'done' | 'stop' | 'updateViewport'>
  // Why: callers gate frames until they have emitted `ready`, and the snapshot captured
  // for a joining subscriber lands inside that window. This replays it once the gate opens.
  flushPendingFrame: () => void
  startViewerEvents?: () => void
}

export type ActiveBrowserScreencastSubscriber = {
  sendBinary: RpcBinarySender
  emit?: (event: BrowserScreencastResult) => void
  done: Promise<void>
  resolveDone: () => void
  viewport: BrowserScreencastViewport
  budget: BrowserScreencastFrameBudget
  lane: ActiveBrowserScreencastLane
  pendingFrame: Uint8Array<ArrayBufferLike> | null
  pendingFrameRetry: ReturnType<typeof setTimeout> | null
  frameCredit?: BrowserScreencastFrameCredit
  stopFrameCredit?: () => void
  stopBinaryControl?: () => void
  // Why: identifies the viewer across reconnects, which the RPC connectionId cannot — a new
  // socket never reuses the old id, so a reconnecting device would stack a second subscription.
  pairedDeviceId?: string
  delivery: ScreencastSubscriberDeliveryState
  stopObservingDownloads?: () => void
  takesContextMenus?: true
  stopViewerEvents?: () => void
}

export type ActiveBrowserScreencastPage = {
  format: 'jpeg' | 'png'
  session: BrowserScreencastSession | null
  started: Promise<BrowserScreencastSession>
  stopping: boolean
  subscribers: Map<string, ActiveBrowserScreencastSubscriber>
  viewportOwnerSubscriptionId: string | null
  viewportMutation: number
  lanes: ActiveBrowserScreencastLane[]
  stopContextMenuWatch?: () => void
}

export type ScreencastLaneFrames = {
  subscriptionIds: Set<string>
  lastFrame: Uint8Array<ArrayBufferLike> | null
}

export type ActiveBrowserScreencastLane = {
  opened: Promise<BrowserScreencastLane>
  frames: ScreencastLaneFrames
  appliedBudget: BrowserScreencastFrameBudget
}
