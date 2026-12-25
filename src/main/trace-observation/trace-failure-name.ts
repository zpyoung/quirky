/** An error's message can quote what was being written, so only its name is logged. */
export function failureName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown'
}
