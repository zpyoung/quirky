/** Suggestions among the review notes of a workspace. The user edits, sends or removes them. */
export type ReviewNotesContext = {
  /**
   * Only for a command that the user started in the desktop app or on a paired device. Adding the
   * same key again changes nothing. Nothing is sent to an agent and nothing runs.
   */
  add(input: {
    projectKey: string
    workspaceId: string
    /** Your own name for the note, such as a digest of what it is about. */
    key: string
    /** Relative to the workspace. */
    path: string
    lines: { start: number; end: number }
    /** Plain text, up to 8,000 characters. The host puts the name of your plugin above it. */
    body: string
  }): Promise<{ status: 'added' | 'already_added' | 'too_many_notes' | 'unavailable' }>
  /** Which of your own notes the user kept. It never says anything about other notes. */
  status(input: {
    projectKey: string
    workspaceId: string
    keys: string[]
  }): Promise<{ notes: { key: string; state: 'open' | 'sent' }[] }>
}
