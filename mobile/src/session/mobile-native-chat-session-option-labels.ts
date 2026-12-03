import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../../../src/shared/native-chat-session-options'
import { effortChangeNoticeEnglish } from '../../../src/shared/native-chat-picker-rules'

export type PriorEffort = Pick<SessionOptionSelectChoice, 'value' | 'label'>

/** The effort a model switch starts from, which the carry-over rules measure the new model against. */
export function currentEffortChoice(
  snapshot: readonly SessionOptionDescriptor[]
): PriorEffort | null {
  const kind = snapshot.find((descriptor) => descriptor.id === 'effort')?.kind
  if (kind?.type !== 'select' || !kind.currentValue) {
    return null
  }
  const current = kind.currentValue
  const choice = kind.choices.find((candidate) => candidate.value === current)
  return { value: current, label: choice?.label ?? current }
}

export function currentSelectValue(
  snapshot: readonly SessionOptionDescriptor[],
  id: string
): string | null {
  const kind = snapshot.find((descriptor) => descriptor.id === id)?.kind
  return kind?.type === 'select' ? (kind.currentValue ?? null) : null
}

/** What the effort control now shows when it differs from the effort the user had before switching
 *  to `model`; null once the effort matches again or the model moved on. */
export function effortCarryNotice(
  carry: { prior: PriorEffort; model: string },
  snapshot: readonly SessionOptionDescriptor[]
): string | null {
  if (currentSelectValue(snapshot, 'model') !== carry.model) {
    return null
  }
  const effort = currentEffortChoice(snapshot)
  if (!effort || effort.value === carry.prior.value) {
    return null
  }
  const kind = snapshot.find((descriptor) => descriptor.id === 'model')?.kind
  const model =
    kind?.type === 'select'
      ? (kind.choices.find((choice) => choice.value === carry.model)?.label ?? null)
      : null
  return effortChangeNoticeEnglish({ effort: effort.label, model })
}
