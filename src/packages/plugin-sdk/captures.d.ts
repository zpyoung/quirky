/** A record of another plugin, by that plugin's own IDs. */
export type CaptureRecord = {
  kind: 'record'
  pluginKey: string
  type: string
  id: string
  revision?: string
}

/** One thing the user picked to save. It is only a draft until your plugin stores something. */
export type CaptureDraft = {
  version: 1
  captureId: string
  /** The only project it can be saved to, or null when any approved one will do. */
  projectKey: string | null
  suggestedProjectKey: string | null
  title: string
  source:
    | { kind: 'page'; url: string }
    | { kind: 'chat' }
    /** Nothing leads back to terminal output, so only its excerpt can be kept. */
    | { kind: 'terminal' }
    | { kind: 'artifact'; expiresAt: number | null }
    | CaptureRecord
  /** Plain text the user selected, or null when it looks like a password or key. Ask before you keep it. */
  excerpt: { text: string; shortened: boolean } | null
}

export type CaptureConfirmResult =
  | {
      status: 'ready'
      draft: CaptureDraft
      /** Leads back to a chat or an artifact, and is null for anything else. */
      handle: string | null
    }
  | { status: 'gone' | 'other_project' | 'source_missing' | 'source_changed' }

/** Desktop invocations only. */
export type CapturesContext = {
  read(input: {
    projectKey: string
    captureId: string
  }): Promise<{ status: 'ready'; draft: CaptureDraft } | { status: 'gone' }>
  /** Call it when you save. It checks the source and the project again. */
  confirm(input: { projectKey: string; captureId: string }): Promise<CaptureConfirmResult>
  open(input: {
    projectKey: string
    source: { kind: 'handle'; handle: string } | CaptureRecord
  }): Promise<{ result: 'opened' | 'missing' | 'changed' | 'unavailable' }>
}
