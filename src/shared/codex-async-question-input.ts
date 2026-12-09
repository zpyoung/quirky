/** Return accepted immediately; nonblocking questions receive answers in later user messages ({questions:[{title, options?: string[]}]}). */
export const CODEX_ASYNC_QUESTION_TOOL = 'request_user_input_async'

/** Whether a tool input carries at least one titled question. */
export function hasCodexAsyncQuestions(input: unknown): boolean {
  if (
    !input ||
    typeof input !== 'object' ||
    !('questions' in input) ||
    !Array.isArray(input.questions)
  ) {
    return false
  }
  return input.questions.some(
    (raw: unknown) =>
      raw !== null && typeof raw === 'object' && 'title' in raw && typeof raw.title === 'string'
  )
}
