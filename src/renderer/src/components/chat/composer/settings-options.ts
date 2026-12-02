import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../../../../../shared/native-chat-session-options'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-chat-permission-mode'

export type ModelPopoverControls = {
  model: SessionOptionDescriptor | undefined
  effort: SessionOptionDescriptor | undefined
  /** Everything else the agent lets this session change, shown under effort. */
  extras: SessionOptionDescriptor[]
  /** Picker-only agent commands, shown as rows at the end. */
  actions: SessionOptionDescriptor[]
}

/** Sorts the snapshot into what the model popover renders; the permission mode has its own chip. */
export function modelPopoverControls(
  snapshot: readonly SessionOptionDescriptor[]
): ModelPopoverControls {
  const plain = snapshot.filter((descriptor) => descriptor.action === undefined)
  return {
    model: plain.find((descriptor) => descriptor.id === 'model'),
    effort: plain.find((descriptor) => descriptor.id === 'effort'),
    extras: plain.filter(
      (descriptor) =>
        descriptor.id !== 'model' &&
        descriptor.id !== 'effort' &&
        descriptor.id !== AGENT_CHAT_PERMISSION_MODE_OPTION_ID
    ),
    actions: snapshot.filter((descriptor) => descriptor.action !== undefined)
  }
}

export function selectedChoice(
  descriptor: SessionOptionDescriptor
): SessionOptionSelectChoice | undefined {
  return descriptor.kind.type === 'select'
    ? descriptor.kind.choices.find((choice) => choice.value === descriptor.kind.currentValue)
    : undefined
}

/** The names of the model and effort in force, those the session reports. */
export function modelAndEffortLabels(snapshot: readonly SessionOptionDescriptor[]): string[] {
  return ['model', 'effort'].flatMap((id) => {
    const descriptor = snapshot.find((candidate) => candidate.id === id)
    const choice = descriptor ? selectedChoice(descriptor) : undefined
    return choice ? [choice.label] : []
  })
}
