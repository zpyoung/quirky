import type { SharedSkillLaunch } from '../../../shared/native-chat-shared-skills'

type ChangeListener = (sessionId: string) => void

/**
 * What each running chat's engine was started with, readable synchronously so a catalog read or a
 * send never waits on disk. The launch side writes it; client delivery, send and skill-use
 * detection read it.
 */
export class SharedSkillSessionRegistry {
  private readonly launches = new Map<string, SharedSkillLaunch>()
  private readonly listeners = new Set<ChangeListener>()

  /** Replaces the chat's launch and tells listeners. */
  set(sessionId: string, launch: SharedSkillLaunch): void {
    this.launches.set(sessionId, launch)
    this.emit(sessionId)
  }

  get(sessionId: string): SharedSkillLaunch | undefined {
    return this.launches.get(sessionId)
  }

  /** Codex refused the extra skill roots, so the chat's skills must go as pointers instead. */
  markDeliveryRefused(sessionId: string): void {
    const launch = this.launches.get(sessionId)
    if (!launch || launch.deliveryRefused) {
      return
    }
    this.launches.set(sessionId, { ...launch, deliveryRefused: true })
    this.emit(sessionId)
  }

  /** Listens for any chat's launch changing; returns the function that stops listening. */
  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  delete(sessionId: string): void {
    if (this.launches.delete(sessionId)) {
      this.emit(sessionId)
    }
  }

  private emit(sessionId: string): void {
    for (const listener of this.listeners) {
      try {
        listener(sessionId)
      } catch (error) {
        console.warn(
          `[shared-skills] registry listener failed: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }
}

/** The host's one registry, shared by the launch side and client delivery. */
export const defaultSharedSkillSessionRegistry = new SharedSkillSessionRegistry()
