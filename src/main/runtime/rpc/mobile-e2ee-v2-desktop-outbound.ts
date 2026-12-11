import type { WebSocket } from 'ws'
import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue
} from '../../../shared/ws-outbound-backpressure-queue'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'
import {
  mobileE2EEBinaryPayloadAdmissionBytes,
  mobileE2EETextPayloadAdmissionBytes
} from './mobile-e2ee-outbound-admission'
import type {
  MobileE2EEOutboundMemoryBudget,
  MobileE2EEOutboundSocketMemory
} from './mobile-e2ee-outbound-memory-budget'
import {
  REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES,
  REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES
} from '../../../shared/remote-runtime-memory-limits'

const V2_SOCKET_SOFT_CAP_BYTES = 512 * 1024

export type DesktopMobileE2EEV2OutboundItem =
  | { kind: 'text'; plaintext: string }
  | { kind: 'binary'; plaintext: Uint8Array<ArrayBufferLike> }

export function desktopMobileE2EEV2OutboundItemBytes(
  item: DesktopMobileE2EEV2OutboundItem
): number {
  const bytes =
    item.kind === 'text'
      ? mobileE2EETextPayloadAdmissionBytes(item.plaintext)
      : mobileE2EEBinaryPayloadAdmissionBytes(item.plaintext)
  if (!Number.isFinite(bytes)) {
    return bytes
  }
  const sealedBytes = bytes + REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES
  if (item.kind === 'text') {
    return Math.ceil(sealedBytes / 3) * 4
  }
  return sealedBytes <= REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES
    ? sealedBytes
    : Number.POSITIVE_INFINITY
}

export function createDesktopMobileE2EEV2OutboundQueue(args: {
  ws: WebSocket
  session: DesktopMobileE2EEV2Session
  onOverflow: () => void
  memoryBudget: MobileE2EEOutboundMemoryBudget
  socketMemory: MobileE2EEOutboundSocketMemory
}): WsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem> {
  return createWsOutboundBackpressureQueue<DesktopMobileE2EEV2OutboundItem>({
    // Why: sealing happens only after queue admission, so counters cannot be
    // consumed by an item rejected at the bounded queue boundary.
    send: (item) => {
      if (item.kind === 'text') {
        args.ws.send(args.session.sealText(item.plaintext))
      } else {
        const sealed = args.session.sealBinary(item.plaintext)
        args.ws.send(Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength), {
          binary: true
        })
      }
    },
    byteLengthOf: desktopMobileE2EEV2OutboundItemBytes,
    getBufferedAmount: () => args.ws.bufferedAmount,
    isWritable: () => args.ws.readyState === args.ws.OPEN,
    canSend: (bytes) => args.socketMemory.canSend(bytes),
    claimQueuedBytes: (bytes) => args.memoryBudget.claimQueuedBytes(bytes),
    softCapBytes: V2_SOCKET_SOFT_CAP_BYTES,
    onOverflow: args.onOverflow
  })
}
