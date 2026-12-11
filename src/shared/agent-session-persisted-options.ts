const MAX_OPTION_FIELD_LENGTH = 512

export function isAgentSessionOptions(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const entries = Object.entries(value)
  return (
    entries.length <= 32 &&
    entries.every(
      ([key, option]) =>
        key.length > 0 &&
        key.length <= MAX_OPTION_FIELD_LENGTH &&
        typeof option === 'string' &&
        option.length > 0 &&
        option.length <= MAX_OPTION_FIELD_LENGTH
    )
  )
}
