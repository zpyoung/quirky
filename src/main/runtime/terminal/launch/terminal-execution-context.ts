import { QuirkyRuntimeWithRegisterPty } from '../lifecycle/pty-registration'

export abstract class QuirkyRuntimeWithPreparePtyExecutionContext extends QuirkyRuntimeWithRegisterPty {
  protected abstract disposeHeadlessTerminal(ptyId: string): void

  preparePtyExecutionContext(
    ptyId: string,
    options: { resetIncarnation?: boolean; preserveExisting?: boolean } = {}
  ): boolean {
    const hadExistingContext = this.ptysById.has(ptyId)
    if (options.preserveExisting && hadExistingContext) {
      // Why: attach-time settings are only a fallback for a live PTY.
      return false
    }

    if (options.resetIncarnation) {
      // Why: an explicit new lifecycle supersedes an unidentifiable exit from the reused PTY id.
      this.pendingPtyRegistrationIncarnations.get(ptyId)?.exitedIncarnations.clear()
      this.disposeHeadlessTerminal(ptyId)
      this.osc7ScanTailByPtyId.delete(ptyId)
      this.terminalCwdByPtyId.delete(ptyId)
      this.terminalFileUriHostnameByPtyId.delete(ptyId)
    }

    return options.resetIncarnation === true || !hadExistingContext
  }

  /** Record the spawn launch command so the per-PTY Command Code detector can
   *  arm from it (renderer startupCommand parity). Best-effort: a chunk that
   *  beats this call falls back to the detector's banner arming. */
  noteTerminalSpawnCommand(ptyId: string, command: string | null | undefined): void {
    const trimmed = typeof command === 'string' ? command.trim() : ''
    if (trimmed.length > 0) {
      this.terminalSpawnCommandsByPtyId.set(ptyId, trimmed)
    }
  }
}
