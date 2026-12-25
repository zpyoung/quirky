import { changedRecordCodec } from './changed-record-frames.ts'
import { latestFrameDelivery } from './latest-frame-delivery.ts'
import { RunSubscriptions } from './run-subscriptions.ts'
import type { CreateArm } from './subscription-arm.ts'

export const createNativeSubscription: CreateArm = (host) =>
  new RunSubscriptions(host, changedRecordCodec, latestFrameDelivery)
