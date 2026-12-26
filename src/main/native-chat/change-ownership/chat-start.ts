import type { OwnershipState } from './ownership-state'

/** Notes, once, what the workspace held when the chat began: whatever differs is work. */
export class ChatStart {
  private noting: Promise<void> | null = null

  constructor(
    private readonly state: OwnershipState,
    private readonly deps: {
      files: () => Promise<string | null>
      isUntouched: () => boolean
      warn: (message: string, error: unknown) => void
    }
  ) {}

  note(): Promise<void> {
    if (this.state.now.start !== null) {
      return Promise.resolve()
    }
    this.noting ??= this.read()
      .catch((error: unknown) =>
        this.deps.warn('reading the files a chat starts with failed', error)
      )
      .finally(() => {
        this.noting = null
      })
    return this.noting
  }

  /** Whether the chat may have changed anything. */
  isPast(files: string | null): boolean {
    const noted = this.state.now.start?.files ?? null
    return noted === null || files !== noted
  }

  private async read(): Promise<void> {
    const files = await this.deps.files()
    // Files read after the agent began would hide what it had already changed.
    this.state.set({ start: { files: this.deps.isUntouched() ? files : null } })
  }
}
