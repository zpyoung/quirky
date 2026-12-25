import type { Known } from '../../packages/plugin-sdk/trajectory'
import {
  collapseDeliveries,
  SHADOW_EVENT_LIMIT,
  SHADOW_INPUT_NAMES,
  SHADOW_SNAPSHOT_VERSION,
  type ShadowAsOf,
  type ShadowDelivery,
  type ShadowInputName,
  type ShadowSubject
} from './shadow-snapshot'

/** What one recorder stored for a run, numbered in one log. */
export type ShadowRecording = {
  log: string
  deliveries: readonly ShadowDelivery[]
  /** Each entry replaces the earlier one of its name. `value` is validated by the boundary. */
  inputs: readonly { name: ShadowInputName; position: number; value: unknown }[]
}

/** The recording as it stood at one position. `subject` is the attempt that was current then. */
export function freezeShadowSnapshot(
  recording: ShadowRecording,
  { position, at, subject }: { position: number; at: ShadowAsOf['at']; subject: ShadowSubject }
) {
  const { deliveries, conflicts } = collapseDeliveries(
    recording.deliveries.filter(
      (delivery) =>
        delivery.position <= position &&
        delivery.event.scope.project === subject.project &&
        delivery.event.scope.host === subject.host &&
        delivery.event.scope.run === subject.run
    )
  )
  // One is enough to mark the prefix as contradictory.
  const contradiction = conflicts.slice(-1)
  const kept = deliveries.slice(-(SHADOW_EVENT_LIMIT - contradiction.length))
  const inputs = new Map<ShadowInputName, Known<{ position: number; value: unknown }>>(
    SHADOW_INPUT_NAMES.map((name) => [name, { unknown: 'not_recorded' }])
  )
  const seen = new Map<ShadowInputName, number>()
  for (const input of recording.inputs) {
    if (input.position <= position && input.position >= (seen.get(input.name) ?? 0)) {
      seen.set(input.name, input.position)
      inputs.set(input.name, { position: input.position, value: input.value })
    }
  }
  return {
    version: SHADOW_SNAPSHOT_VERSION,
    asOf: { log: recording.log, position, at },
    subject,
    prefix: {
      deliveries: [...kept, ...contradiction],
      omitted: deliveries.length - kept.length
    },
    inputs: Object.fromEntries(inputs)
  }
}
