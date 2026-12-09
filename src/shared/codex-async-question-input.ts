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

/** Codex's default `chat.skip_question` key (Ctrl+]) as legacy, kitty and modifyOtherKeys bytes;
 *  a remapped key is not seen. */
const CODEX_SKIP_QUESTION_INPUTS: ReadonlySet<string> = new Set([
  '\x1d',
  '\x1b[93;5u',
  '\x1b[93;5:1u',
  '\x1b[27;5;93~'
])

export function isCodexSkipQuestionInput(data: string): boolean {
  return CODEX_SKIP_QUESTION_INPUTS.has(data)
}
