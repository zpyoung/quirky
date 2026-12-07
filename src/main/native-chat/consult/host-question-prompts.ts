// Questions Quirky itself asks in a chat, such as the consult budget's. The item is a standard
// `question`, so every client answers it the way it answers an agent's; the answer is routed here
// instead of to the agent's adapter.

type HostQuestionAnswer = (selectedOptionId: string | null) => void

const pending = new Map<string, HostQuestionAnswer>()

function key(sessionId: string, itemId: string): string {
  return `${sessionId}\u0000${itemId}`
}

/** Routes the answer to `itemId` in the chat to `answer`, once. A null answer means the question
 *  was dismissed without a choice. Returns the release. */
export function registerHostQuestion(
  sessionId: string,
  itemId: string,
  answer: HostQuestionAnswer
): () => void {
  const id = key(sessionId, itemId)
  pending.set(id, answer)
  return () => {
    if (pending.get(id) === answer) {
      pending.delete(id)
    }
  }
}

export function isHostQuestion(sessionId: string, itemId: string): boolean {
  return pending.has(key(sessionId, itemId))
}

/** Delivers the answer and forgets the question; false when Quirky asked no such question. */
export function answerHostQuestion(
  sessionId: string,
  itemId: string,
  selectedOptionId: string | null
): boolean {
  const id = key(sessionId, itemId)
  const answer = pending.get(id)
  if (!answer) {
    return false
  }
  pending.delete(id)
  answer(selectedOptionId)
  return true
}
