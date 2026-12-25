import { chordDeltaCodec } from './chord-delta-frames.ts'
import { latestFrameDelivery } from './latest-frame-delivery.ts'
import { RunSubscriptions } from './run-subscriptions.ts'
import type { CreateArm } from './subscription-arm.ts'

export const createChordDelta: CreateArm = (host) =>
  new RunSubscriptions(host, chordDeltaCodec, latestFrameDelivery)
