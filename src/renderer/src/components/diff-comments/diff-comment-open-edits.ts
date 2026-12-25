type OpenEdit = { body: string; saving: boolean }

/** Unsaved text of notes being edited, held outside the cards because a model swap destroys them. */
export class DiffCommentOpenEdits {
  private readonly edits = new Map<string, OpenEdit>()
  private readonly restoreListeners = new Map<string, (body: string) => void>()

  /** Undefined while a save is in flight: reopening that text could submit it twice. */
  restorableBody(commentId: string): string | undefined {
    const edit = this.edits.get(commentId)
    return edit?.saving ? undefined : edit?.body
  }

  setBody(commentId: string, body: string): void {
    this.edits.set(commentId, { body, saving: false })
  }

  discard(commentId: string): void {
    this.edits.delete(commentId)
  }

  onRestore(commentId: string, listener: (body: string) => void): () => void {
    this.restoreListeners.set(commentId, listener)
    return () => {
      if (this.restoreListeners.get(commentId) === listener) {
        this.restoreListeners.delete(commentId)
      }
    }
  }

  async save(
    commentId: string,
    body: string,
    submit: (body: string) => Promise<boolean>
  ): Promise<boolean> {
    const edit: OpenEdit = { body, saving: true }
    this.edits.set(commentId, edit)
    const submittingCard = this.restoreListeners.get(commentId)
    let saved = false
    try {
      saved = await submit(body)
      return saved
    } finally {
      // A replaced entry means the note was deleted, cancelled or edited again since.
      if (this.edits.get(commentId) === edit) {
        if (saved) {
          this.edits.delete(commentId)
        } else {
          edit.saving = false
          const currentCard = this.restoreListeners.get(commentId)
          if (currentCard !== submittingCard) {
            currentCard?.(body)
          }
        }
      }
    }
  }
}
