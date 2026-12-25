import type { AgentJournalMessageItem } from '../agent-session-journal-types'
import { viewAnswerText } from './read-only-view-summary'
import type { ResolvedViewReply } from './view-interaction-types'

/** One line, so a label can't pass for a second answer or start a line of its own. */
function oneLine(label: string): string {
  return label.replace(/\s+/gu, ' ').trim()
}

/**
 * The message that carries an accepted answer: plain text any agent reads, in the wording the
 * person saw. It opens with fixed words, so no label or value is read as a command.
 */
export function viewReplyMessage(
  view: { viewId: string; title: string },
  reply: ResolvedViewReply
): AgentJournalMessageItem {
  const answers = reply.fields.map((field) => {
    const question = oneLine(field.question)
    const answer = viewAnswerText(field)
    return `- ${question}${/[?:]$/u.test(question) ? '' : ':'} ${field.optionLabels ? oneLine(answer) : answer}`
  })
  const text = [
    `My answer to "${oneLine(view.title)}": ${oneLine(reply.actionLabel)}`,
    ...(answers.length > 0 ? ['', ...answers] : [])
  ].join('\n')
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    answersView: { viewId: view.viewId }
  }
}
