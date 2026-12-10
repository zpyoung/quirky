import {
  SessionConfigSelectGroupSchema,
  SessionConfigSelectOptionSchema,
  type SessionConfigOption,
  type SessionConfigSelectOption
} from './generated/acp-protocol.generated'

export type AcpSelectOption = Extract<SessionConfigOption, { type: 'select' }>

export function selectChoices(option: AcpSelectOption): SessionConfigSelectOption[] {
  const choices: SessionConfigSelectOption[] = []
  for (const entry of option.options) {
    const group = SessionConfigSelectGroupSchema.safeParse(entry)
    if (group.success) {
      choices.push(...group.data.options)
      continue
    }
    const choice = SessionConfigSelectOptionSchema.safeParse(entry)
    if (choice.success) {
      choices.push(choice.data)
    }
  }
  return choices
}

/** Some agents advertise an on/off thinking switch in the effort category too. */
export function acpEffortOption(options: readonly SessionConfigOption[]): AcpSelectOption | null {
  let effort: AcpSelectOption | null = null
  let count = 0
  for (const option of options) {
    if (option.type === 'select' && option.category === 'thought_level') {
      const length = selectChoices(option).length
      if (!effort || length > count) {
        effort = option
        count = length
      }
    }
  }
  return effort
}
