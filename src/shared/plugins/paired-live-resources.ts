import { z } from 'zod'
import { openEnum } from '../zod-salvage'
import { frameOf, liveResourceUnavailableReasons } from './live-resources'
import { projectScope } from './project-catalog'

const sequence = z.number().int().positive()
const unavailable = z.object({
  type: z.literal('unavailable'),
  // A newer host may know more reasons.
  reason: openEnum(
    [
      ...liveResourceUnavailableReasons,
      'too_many_subscriptions',
      /** The provider declares no version that paired devices may read. */
      'no_paired_version',
      'too_large'
    ],
    'provider_failed'
  )
})

/** Loose objects: a newer host may add to a message, and `applyResourceFrame` checks each frame. */
export const pairedResourceMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    /** Names this stream in acknowledgements. A reconnect gets another one. */
    stream: z.uuid(),
    projectKey: projectScope,
    /** False means that the held view must be dropped now, before the snapshot arrives. */
    resumed: z.boolean(),
    /** The stream ends unless it is acknowledged this often. */
    leaseMs: z.number().int().positive()
  }),
  z.object({
    type: z.literal('frame'),
    sequence,
    /** Opaque. It says under which rights the frame was sent, and only this host can compare it. */
    grant: z.string().min(1).max(128),
    /** The host's clock, for reading the frame's `expiresAt` and `freshness`. */
    sentAt: z.number().int().nonnegative(),
    frame: frameOf('snapshot', 'change', 'closed')
  }),
  unavailable,
  z.object({ type: z.literal('end') })
])
export type PairedResourceMessage = z.infer<typeof pairedResourceMessage>
export type PairedResourceUnavailableReason = z.infer<typeof unavailable>['reason']

export const pairedResourceAcknowledgement = z.object({
  /** False once the host let go of the stream. Subscribe again to continue. */
  held: z.boolean()
})
