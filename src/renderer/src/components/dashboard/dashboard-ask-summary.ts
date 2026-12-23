import { parseAskFromStatus } from '../../../../shared/native-chat-ask'

/** Readable board text for pending prompts, without making trust or approval prompts answerable. */
export function dashboardAskSummary(
  interactivePrompt: string | undefined | null,
  toolName?: string
): string | undefined {
  if (!interactivePrompt) {
    return undefined
  }
  const question = parseAskFromStatus(interactivePrompt, toolName)?.questions[0]?.question
  if (question) {
    return question
  }
  try {
    const parsed: unknown = JSON.parse(interactivePrompt)
    if (parsed && typeof parsed === 'object') {
      if ('questions' in parsed && Array.isArray(parsed.questions)) {
        const first: unknown = parsed.questions[0]
        if (first && typeof first === 'object') {
          const text =
            'question' in first && typeof first.question === 'string' && first.question.trim()
              ? first.question
              : 'title' in first
                ? first.title
                : undefined
          if (typeof text === 'string' && text.trim()) {
            return text
          }
        }
      }
      if ('approval' in parsed && parsed.approval && typeof parsed.approval === 'object') {
        const approval = parsed.approval
        if (
          'summary' in approval &&
          typeof approval.summary === 'string' &&
          approval.summary.trim()
        ) {
          return approval.summary
        }
        if ('tool' in approval && typeof approval.tool === 'string' && approval.tool.trim()) {
          return approval.tool
        }
      }
    }
  } catch {
    return interactivePrompt
  }
  return interactivePrompt
}
