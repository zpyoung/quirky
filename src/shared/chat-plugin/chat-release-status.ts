export type ChatReleaseRef = { releaseId: string; version: string }

export type ChatReleaseFailureReason =
  | 'render-error'
  | 'load-error'
  | 'incompatible-host'
  | 'renderer-gone'
  | 'unresponsive'
  | 'confirm-timeout'
  | 'interrupted'
  | 'missing-files'

/** Persisted at `<root>/state.json`; a null ref means the bundled release. */
export type ChatReleaseState = {
  schema: 1
  active: ChatReleaseRef | null
  previous: ChatReleaseRef | null
  candidate: ChatReleaseRef | null
  trial: { release: ChatReleaseRef; fallback: ChatReleaseRef | null; startedAt: string } | null
  /** Release ids never auto-activated again; newest last, max 20. */
  failed: string[]
  lastFailure: { release: ChatReleaseRef; reason: ChatReleaseFailureReason; at: string } | null
  /** Unpackaged builds only. */
  avatarOverride: ChatReleaseRef | null
}

export const CHAT_RELEASE_CHANNELS = {
  getStatus: 'chatRelease:getStatus',
  checkForUpdate: 'chatRelease:checkForUpdate',
  installFromFile: 'chatRelease:installFromFile',
  beginTrial: 'chatRelease:beginTrial',
  confirmTrial: 'chatRelease:confirmTrial',
  reportFailure: 'chatRelease:reportFailure',
  rollBack: 'chatRelease:rollBack',
  recoverWindow: 'chatRelease:recoverWindow',
  setAvatarOverride: 'chatRelease:setAvatarOverride',
  changed: 'chatRelease:changed'
} as const

/** A release the renderer can import: its entry and stylesheet URLs plus the host modules it needs. */
export type ChatReleaseLoadable = ChatReleaseRef & {
  url: string
  styles: string[]
  requires: Record<string, string[]>
}

export type ChatReleaseStatus = {
  /** Null means the bundled release. */
  effective: ChatReleaseLoadable | null
  avatarOverride: ChatReleaseLoadable | null
  candidate: ChatReleaseLoadable | null
  trial: ChatReleaseRef | null
  previous: ChatReleaseRef | null
  rollbackTarget: ChatReleaseRef | 'bundled' | null
  lastFailure: ChatReleaseState['lastFailure']
  updateSource: 'configured' | 'none'
  checking: boolean
  updateError: string | null
  recoveryMode: boolean
}

export type ChatReleaseApi = {
  getStatus(): Promise<ChatReleaseStatus>
  checkForUpdate(): Promise<ChatReleaseStatus>
  /** Unpackaged builds only. */
  installFromFile(path: string): Promise<ChatReleaseStatus>
  beginTrial(releaseId: string): Promise<ChatReleaseStatus>
  confirmTrial(releaseId: string): Promise<ChatReleaseStatus>
  reportFailure(
    releaseId: string,
    reason: ChatReleaseFailureReason,
    detail: string
  ): Promise<ChatReleaseStatus>
  rollBack(): Promise<ChatReleaseStatus>
  /** Fails or rolls back, then reloads the main window. */
  recoverWindow(): Promise<void>
  /** Unpackaged builds only. */
  setAvatarOverride(releaseId: string | null): Promise<ChatReleaseStatus>
  onChanged(listener: (status: ChatReleaseStatus) => void): () => void
}
