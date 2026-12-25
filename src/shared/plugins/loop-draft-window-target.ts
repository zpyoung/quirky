/** What the app's own window fills New loop with. It holds a workspace ID, so no plugin receives it. */
export type LoopDraftWindowTarget = {
  /** Issued by the host for this draft. Start loop sends it back as the loop's `operationId`. */
  operationId: string
  /** A raw worktree ID, or a `folder:` key. */
  worktreeId: string
  name: string
  prompt: string
}
