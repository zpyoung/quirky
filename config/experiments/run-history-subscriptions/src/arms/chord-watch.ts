import { changedRecordCodec } from './changed-record-frames.ts'
import { chordWatchDelivery } from './chord-watch-delivery.ts'
import { RunSubscriptions } from './run-subscriptions.ts'
import type { CreateArm } from './subscription-arm.ts'

export const createChordWatch: CreateArm = (host) =>
  new RunSubscriptions(host, changedRecordCodec, chordWatchDelivery)
