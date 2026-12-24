import { z } from 'zod'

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

// entity spelling is not the text Codex paints, so it cannot fence a terminal answer
const CHOICE_TEXT = z
  .string()
  .min(1)
  .refine((text) => text.trim().length > 0 && !/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/i.test(text))

const SINGLE_CHOICE = z.object({
  codexQuestionId: z.string().min(1).max(1024),
  questions: z.tuple([
    z.object({
      title: CHOICE_TEXT.pipe(z.string().max(16_384)),
      options: z
        .array(CHOICE_TEXT.pipe(z.string().max(512)))
        .min(1)
        .max(9)
    })
  ])
})

export type CodexAsyncChoice = {
  id: string
  title: string
  options: { id: string; label: string }[]
}

/** Only a host-stamped, single choice can be answered outside Codex's terminal editor. */
export function parseCodexAsyncChoice(prompt: string | undefined): CodexAsyncChoice | null {
  try {
    const parsed = SINGLE_CHOICE.safeParse(JSON.parse(prompt ?? ''))
    if (!parsed.success) {
      return null
    }
    const {
      codexQuestionId: id,
      questions: [question]
    } = parsed.data
    return {
      id,
      title: question.title,
      options: question.options.map((label, index) => ({
        id: `${id}/${index}`,
        label: label.trim()
      }))
    }
  } catch {
    return null
  }
}

const SINGLE_FREE_QUESTION = z.object({
  codexQuestionId: z.string().min(1).max(1024),
  questions: z.tuple([
    z.object({
      title: CHOICE_TEXT.pipe(z.string().max(16_384)),
      options: z.array(z.unknown()).max(0).optional()
    })
  ])
})

export type CodexAsyncFreeQuestion = { id: string; title: string }

/** Only a host-stamped, single question without choices takes a typed answer outside Codex's editor. */
export function parseCodexAsyncFreeQuestion(
  prompt: string | undefined
): CodexAsyncFreeQuestion | null {
  try {
    const parsed = SINGLE_FREE_QUESTION.safeParse(JSON.parse(prompt ?? ''))
    return parsed.success
      ? { id: parsed.data.codexQuestionId, title: parsed.data.questions[0].title }
      : null
  } catch {
    return null
  }
}

/** Adds the provider's reply identity only to a single supported choice or free-text question. */
export function codexAsyncChoicePrompt(input: unknown, callId: string): string | null {
  if (!input || typeof input !== 'object') {
    return null
  }
  const stamped = {
    ...input,
    codexQuestionId: JSON.stringify([CODEX_ASYNC_QUESTION_TOOL, callId, 0])
  }
  // zod drops unknown keys, so an agent's extra `question` or `approval` cannot change what is shown
  const choice = SINGLE_CHOICE.safeParse(stamped)
  if (choice.success) {
    return JSON.stringify(choice.data)
  }
  const free = SINGLE_FREE_QUESTION.safeParse(stamped)
  return free.success
    ? JSON.stringify({
        codexQuestionId: free.data.codexQuestionId,
        questions: [{ title: free.data.questions[0].title }]
      })
    : null
}

const CHOICE_REPLIES = z
  .array(
    z.object({
      questionItemId: z.string().min(1).max(1024),
      question: z.string().max(16_384),
      answer: z.string().max(4096)
    })
  )
  .max(32)

export type CodexAsyncChoiceReply = z.infer<typeof CHOICE_REPLIES>[number]

/** Reads bounded reply receipts before status previews truncate the prompt, or from a paired relay. */
export function readCodexAsyncChoiceReplies(value: unknown): CodexAsyncChoiceReply[] | undefined {
  try {
    if (typeof value === 'string') {
      const open = '<send_user_message_question_reply>'
      const close = '</send_user_message_question_reply>'
      const body = value.trim()
      if (!body.startsWith(open) || !body.endsWith(close)) {
        return undefined
      }
      value = JSON.parse(body.slice(open.length, -close.length))
    }
    const parsed = CHOICE_REPLIES.safeParse(value)
    return parsed.success && parsed.data.length > 0 ? parsed.data : undefined
  } catch {
    return undefined
  }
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
