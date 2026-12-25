const REMEMBERED_MESSAGES = 1_000

const messageKey = (sessionId: string, messageId: string): string =>
  JSON.stringify([sessionId, messageId])

/**
 * Which messages were last written by a person, by the id they are sent under. It does not outlive
 * the process, so work that a restart resumes is never taken for something a person just asked for.
 */
class PiDurablePersonMessages {
  private readonly written = new Set<string>()

  note(sessionId: string, messageId: string, isPersons: boolean): void {
    const key = messageKey(sessionId, messageId)
    this.written.delete(key)
    if (isPersons) {
      this.written.add(key)
    }
    const [oldest] = this.written
    if (oldest !== undefined && this.written.size > REMEMBERED_MESSAGES) {
      this.written.delete(oldest)
    }
  }

  has(sessionId: string, messageId: string): boolean {
    return this.written.has(messageKey(sessionId, messageId))
  }
}

export const piDurablePersonMessages = new PiDurablePersonMessages()
